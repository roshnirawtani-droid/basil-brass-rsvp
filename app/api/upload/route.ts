import { safe, json } from "@/lib/http";
import { checkFile, FileError, readWorkbook } from "@/lib/excel";
import { validateWorkbook, isEmail } from "@/lib/validate";
import { createRun, sendInvites } from "@/lib/tick";
import { emailHost, rejectionMail } from "@/lib/emails";
import { lockRun, saveRun, unlockRun } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function reject(errors: string[], hostEmail: string | null, eventId: string | null) {
  let host_notified = false;
  if (hostEmail && isEmail(hostEmail)) {
    host_notified = await emailHost(null, hostEmail, rejectionMail(eventId, errors)).catch(() => false);
  }
  return json({ ok: false, errors, host_notified }, 400);
}

export const POST = safe(async (req: Request) => {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return reject(['No file uploaded. Send the guest list as multipart/form-data field "file".'], null, null);
  }
  const file = form.get("file");
  if (!file || typeof file === "string") {
    return reject(['No file uploaded. Send the guest list as multipart/form-data field "file".'], null, null);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const fileErrors = checkFile(file.name, bytes);
  if (fileErrors.length) return reject(fileErrors, null, null);

  let wb;
  try {
    wb = readWorkbook(bytes);
  } catch (e) {
    if (e instanceof FileError) return reject([e.message], null, null);
    throw e;
  }
  const v = validateWorkbook(wb);
  if (v.errors.length || !v.event) {
    return reject(v.errors.length ? v.errors : ["The workbook could not be validated."], v.hostEmail, v.eventId);
  }

  const run = createRun(v.event, v.guests, v.warnings);
  await lockRun(run.id); // ticks skip this run while invites go out
  let sent = 0;
  let failed = 0;
  let queued = 0;
  try {
    await saveRun(run); // run exists even if sending is slow
    ({ sent, failed, queued } = await sendInvites(run, Date.now() + 45_000));
    run.log.push({ at: new Date().toISOString(), type: "info", message: `Invites: ${sent} sent, ${failed} failed${queued ? `, ${queued} queued (sent by the next ticks, Gmail rate limit)` : ""}` });
    await saveRun(run);
  } finally {
    await unlockRun(run.id).catch(() => {});
  }
  return json({
    ok: true,
    run_id: run.id,
    guests: run.guests.length,
    invites_sent: sent,
    invites_failed: failed,
    invites_queued: queued,
    close_at: run.closeAt,
    warnings: run.warnings,
  });
});
