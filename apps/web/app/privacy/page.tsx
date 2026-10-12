import type { Metadata } from "next";
import { LegalPage } from "../_components/legal";

export const metadata: Metadata = { title: "Privacy" };

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy notice"
      version="Draft 0.1 · 12 October 2026"
      summary={[
        "Rift keeps what it needs to help your family: your name, your Google sign-in, your WhatsApp number, and what you tell it.",
        "Rift reads your calendar and email only if you allow it, and only to help you. It never sends anything without asking.",
        "Your Claude or ChatGPT plan does the thinking. What Rift sends to it follows that provider's terms, including their training settings.",
        "Nobody at Rift reads your email unless you ask us to, and we never use your Google data to train AI models.",
        "You can see, export or delete your data at any time, from chat or from this site.",
      ]}
    >
      <h2>What we collect</h2>
      <p>
        Your Google account&rsquo;s name and email address when you sign in; your WhatsApp number
        when you message Rift; the calendar events and email you let Rift read; and the messages you
        exchange with Rift.
      </p>
      <h2>How we use it</h2>
      <p>
        To run Rift for you: summaries, reminders, lists and answers. Sign-in codes and links are
        stored only as one-way hashes. Google access is stored encrypted and used only on your
        behalf.
      </p>
      <h2>Google user data</h2>
      <p>
        Rift&rsquo;s use and transfer of information received from Google APIs adheres to the Google
        API Services User Data Policy, including the Limited Use requirements. Google data is used
        only to provide features you can see, is not sold, is not used for advertising, and is not
        used to train general AI models.
      </p>
      <h2>Your AI plan</h2>
      <p>
        Rift does its work on your own Claude or ChatGPT plan. Content Rift prepares for you,
        including from your calendar and email, is processed under that provider&rsquo;s terms. You
        can turn off training in your Claude or ChatGPT settings.
      </p>
      <h2>Your choices</h2>
      <p>
        Remove Rift&rsquo;s Google access in your Google Account at any time. Ask Rift &ldquo;delete
        my data&rdquo; in chat, or use this site, to delete your account.
      </p>
      <h2>Contact</h2>
      <p>privacy@rift.example.com</p>
    </LegalPage>
  );
}
