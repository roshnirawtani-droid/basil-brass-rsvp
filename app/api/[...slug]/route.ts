import { json } from "@/lib/http";
const nf = () => json({ ok: false, error: "Unknown API route." }, 404);
export const GET = nf, POST = nf, PUT = nf, PATCH = nf, DELETE = nf;
