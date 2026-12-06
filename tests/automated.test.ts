import { describe, expect, it } from "vitest";
import { detectAutomated } from "@/lib/gmail";

describe("bounces and auto-replies are not RSVPs", () => {
  it.each([
    [{ from: "mailer-daemon@googlemail.com", subject: "Delivery Status Notification (Failure)" }, "bounce"],
    [{ from: "postmaster@outlook.com", subject: "Undeliverable: [EV-01] You're invited" }, "bounce"],
    [{ from: "x@y.com", subject: "Re: hi", contentType: "multipart/report" }, "bounce"],
    [{ from: "asha@x.com", subject: "Automatic reply: [EV-01] You're invited", autoSubmitted: "auto-replied" }, "auto_reply"],
    [{ from: "asha@x.com", subject: "Out of Office: [EV-01] You're invited" }, "auto_reply"],
    [{ from: "asha@x.com", subject: "Re: [EV-01] You're invited", precedence: "auto_reply" }, "auto_reply"],
    [{ from: "asha@x.com", subject: "Re: [EV-01] You're invited: Dinner - please RSVP" }, null],
    [{ from: "asha@x.com", subject: "Re: [EV-01] Quick check", autoSubmitted: "no" }, null],
  ])("%j -> %s", (m, want) => {
    expect(detectAutomated(m)).toBe(want);
  });
});
