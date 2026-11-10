import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CHATGPT_SECURITY_URL, CHATGPT_SWITCH, ChatGptSteps } from "../app/start/ai/chatgpt-steps";

const html = (userCode: string | null) =>
  renderToStaticMarkup(
    createElement(ChatGptSteps, { url: "https://auth.openai.com/codex/device", userCode }),
  );

describe("ChatGPT sign-in steps", () => {
  it("names ChatGPT's switch word for word and links to its Security settings", () => {
    const page = html("AB12-CD34E");
    expect(CHATGPT_SWITCH).toBe("Enable device code authorization for Codex");
    expect(page).toContain(`<b class="font-semibold">${CHATGPT_SWITCH}</b>`);
    expect(page).toContain(`href="${CHATGPT_SECURITY_URL}"`);
    expect(page).toContain("work or school ChatGPT account");
  });

  it("shows the code, OpenAI's page and four numbered steps in order", () => {
    const page = html("AB12-CD34E");
    expect(page).toContain('href="https://auth.openai.com/codex/device"');
    expect(page.match(/AB12-CD34E/g)?.length).toBeGreaterThanOrEqual(2); // the code box and the drawing
    const titles = [
      "Turn on sign-in with a code (once)",
      "Copy your code",
      "Paste it on OpenAI’s page",
      "Come back here",
    ].map((t) => page.indexOf(t));
    expect(titles.every((i) => i >= 0)).toBe(true);
    expect(titles.toSorted((a, b) => a - b)).toEqual(titles);
  });

  it("keeps the drawings away from screen readers", () => {
    const figures = html("AB12-CD34E").match(/<figure[^>]*>/g) ?? [];
    expect(figures).toHaveLength(2);
    for (const f of figures) expect(f).toContain('aria-hidden="true"');
  });

  it("still renders before the code arrives", () => {
    expect(html(null)).toContain("XXXX-XXXXX");
  });
});
