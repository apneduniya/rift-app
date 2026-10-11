import { describe, expect, it } from "vitest";
import { CAPABILITIES } from "./capabilities.js";
import { decide } from "./decide.js";
import { MODES } from "./descriptor.js";
import {
  MS_TAN,
  SPOUSE,
  args,
  automation,
  ctx,
  descriptorFor,
  entry,
  grant,
} from "./test/fixtures.js";

const email = descriptorFor("email.send");
const whatsapp = descriptorFor("whatsapp.send");

describe("§3 automations never block on a permission", () => {
  it("Do it: an in-manifest outward step runs (routine grant), then tells the user", () => {
    const d = decide(
      email,
      args("email.send"),
      ctx({ run: automation("do_it", [entry("email.send")]) }),
    );
    expect(d).toMatchObject({
      outcome: "auto_notify",
      reason: "routine_manifest",
      unattended: true,
      reviewRequired: true,
    });
  });

  it("out-of-manifest outward step is drafted and listed as needs-OK, never asked", () => {
    const d = decide(
      email,
      args("email.send", { recipients: [SPOUSE] }),
      ctx({ run: automation("do_it", [entry("email.send")]) }),
    );
    expect(d).toMatchObject({ outcome: "draft", reason: "out_of_manifest", needsOk: true });
  });

  it("out-of-manifest non-draftable step is skipped and listed as needs-OK", () => {
    const d = decide(
      descriptorFor("note.write"),
      args("note.write"),
      ctx({ run: automation("do_it", []) }),
    );
    expect(d).toMatchObject({ outcome: "deny", reason: "out_of_manifest", needsOk: true });
  });

  it("Draft for me: reads and internal steps run, anything to others is drafted", () => {
    const run = automation("draft_for_me", [
      entry("calendar.read"),
      entry("note.write"),
      entry("email.send"),
    ]);
    expect(
      decide(descriptorFor("calendar.read"), args("calendar.read"), ctx({ run })).outcome,
    ).toBe("auto");
    expect(decide(descriptorFor("note.write"), args("note.write"), ctx({ run })).outcome).toBe(
      "auto",
    );
    expect(decide(email, args("email.send"), ctx({ run }))).toMatchObject({
      outcome: "draft",
      reason: "draft_for_me",
    });
  });

  it("Just tell me: reads only (plus reporting to the user)", () => {
    const run = automation("just_tell_me", [
      entry("mail.read"),
      entry("message.self"),
      entry("note.write"),
    ]);
    expect(decide(descriptorFor("mail.read"), args("mail.read"), ctx({ run })).outcome).toBe(
      "auto",
    );
    expect(decide(descriptorFor("message.self"), args("message.self"), ctx({ run })).outcome).toBe(
      "auto",
    );
    expect(decide(descriptorFor("note.write"), args("note.write"), ctx({ run })).reason).toBe(
      "just_tell_me_reads_only",
    );
  });

  it("first run is a preview for any step that reaches other people", () => {
    const run = automation("do_it", [entry("email.send"), entry("note.write")], { preview: true });
    expect(decide(email, args("email.send"), ctx({ run })).reason).toBe("first_run_preview");
    expect(decide(descriptorFor("note.write"), args("note.write"), ctx({ run })).outcome).toBe(
      "auto",
    );
  });

  it("a descriptor that may not run unattended in this mode is set aside", () => {
    const d = decide(
      { ...email, modes: [] },
      args("email.send"),
      ctx({ run: automation("do_it", [entry("email.send")]) }),
    );
    expect(d).toMatchObject({ outcome: "draft", reason: "mode_not_allowed" });
  });

  it("new email recipient inside the manifest is still drafted", () => {
    const d = decide(
      email,
      args("email.send"),
      ctx({ newRecipient: true, run: automation("do_it", [entry("email.send")]) }),
    );
    expect(d).toMatchObject({ outcome: "draft", reason: "new_recipient", needsOk: true });
  });

  it("manifest template bound: a different template is out of manifest", () => {
    const e = { ...entry("whatsapp.send"), contentBounds: { templateId: "t-pickup" } };
    const run = automation("do_it", [e]);
    expect(
      decide(whatsapp, args("whatsapp.send", { templateId: "t-pickup" }), ctx({ run })).outcome,
    ).toBe("auto_notify");
    expect(
      decide(whatsapp, args("whatsapp.send", { templateId: "t-other" }), ctx({ run })).reason,
    ).toBe("out_of_manifest");
  });

  it("an approved needs-OK item runs as a fresh once-only approval", () => {
    const once = grant({ capability: "email.send", kind: "once", actionHash: "h" });
    const d = decide(
      email,
      args("email.send", { recipients: [SPOUSE] }),
      ctx({ actionHash: "h", grants: [once], run: automation("do_it", []) }),
    );
    expect(d.reason).toBe("approved_once");
  });

  it("never classes stay denied, without needs-OK drafting", () => {
    const d = decide(
      descriptorFor("payment"),
      args("payment"),
      ctx({ run: automation("do_it", [entry("payment")]) }),
    );
    expect(d).toMatchObject({ outcome: "deny", reason: "never_in_v1" });
  });
});

describe("§3 typed slots: untrusted-triggered routines", () => {
  const run = automation("do_it", [entry("whatsapp.send", { recipients: [MS_TAN] })]);

  it("untrusted content filling only typed slots keeps the routine grant", () => {
    const d = decide(
      whatsapp,
      args("whatsapp.send"),
      ctx({ run, taint: { tainted: true, typedSlotsOnly: true } }),
    );
    expect(d.outcome).toBe("auto_notify");
  });

  it("free text, links or recipients from untrusted content become a draft", () => {
    const d = decide(
      whatsapp,
      args("whatsapp.send"),
      ctx({ run, taint: { tainted: true, typedSlotsOnly: false } }),
    );
    expect(d).toMatchObject({ outcome: "draft", reason: "tainted", needsOk: true });
  });

  it("typed slots never revive non-routine standing grants", () => {
    const g = grant({
      capability: "whatsapp.send",
      kind: "recipient",
      target: { recipients: [SPOUSE] },
    });
    const d = decide(
      whatsapp,
      args("whatsapp.send", { recipients: [SPOUSE] }),
      ctx({ run, grants: [g], taint: { tainted: true, typedSlotsOnly: true } }),
    );
    expect(d.outcome).toBe("draft");
  });
});

describe("invariant: an automation run never returns ask", () => {
  const flags = [true, false];
  it("holds for every capability × mode × taint × preview × manifest", () => {
    for (const c of CAPABILITIES) {
      for (const mode of MODES) {
        for (const tainted of flags) {
          for (const preview of flags) {
            for (const inManifest of flags) {
              const run = automation(mode, inManifest ? [entry(c)] : [], { preview });
              const group =
                c === "group.post"
                  ? { group: { presentTiers: ["owner" as const], replyingToMention: true } }
                  : {};
              const d = decide(
                descriptorFor(c),
                args(c),
                ctx({ run, taint: { tainted, typedSlotsOnly: false }, ...group }),
              );
              expect(d.outcome, `${c} ${mode} tainted=${tainted} preview=${preview}`).not.toBe(
                "ask",
              );
              expect(d.unattended).toBe(true);
            }
          }
        }
      }
    }
  });
});
