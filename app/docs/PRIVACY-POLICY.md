# Skeypr Privacy Policy

_Last updated: 1 November 2026_

Skeypr is a smart visual calendar for iPhone, made by FY Tempo. This policy
says, plainly, what stays on your device, what leaves it, where it goes, and how
to delete it.

The short version: Skeypr works without an account, and then your calendar
stays on your phone. If you sign in, your calendar syncs to your account.
Skeypr AI is off until you say yes. With it on, what you say in Add and the
calendar items it needs go through our server to **Anthropic** and **Google** so
they can be understood. You can turn it off at any time. Nothing is sold, and
there are no ads or analytics.

---

## Using Skeypr without an account

You can use every part of the calendar without signing in. In that case the
following lives only in your iPhone's app storage (and, where noted, in the iOS
Keychain, where it is encrypted by the system):

- Your calendar events, reminders, habits and goals
- Your journal and voice notes ("Ramble"), their transcripts and the recordings
- Notes and file attachments you add to an hour of your day
- Your contact lists and outreach history
- Your username, settings and consent choices
- The Vault, additionally protected by Face ID

Skeypr **never reads through your iPhone's Contacts.** Contacts in Skeypr are
ones you typed in, imported from a file you chose, or added one at a time
through Apple's own contact picker, which hands the app only the single person
you tap. Saving a Skeypr contact out to your iPhone contacts writes; it does not
read.

Skeypr **cannot send messages or email on your behalf.** Where it helps you
write something, it drafts it and hands it to you.

If you delete the app without ever signing in, this data is deleted with it.

---

## Your account, and what syncs

Signing in is optional. You can use **Sign in with Apple**, **Sign in with
Google**, or an email address and password. Accounts are provided by **Firebase
Authentication** (Google). We store your account id and your email address. With
Sign in with Apple you may choose to hide your email, in which case we only see
Apple's relay address. Google may pass on your name and photo, which Firebase
keeps with the account; Skeypr does not use them.

When you are signed in, the following syncs to your account so that every
device you sign into shows the same week:

- Calendar events, elements and signals, including events from calendars you
  connect (see "Calendars you connect")
- Reminders and reminder categories
- Contact lists, contacts and outreach history
- Call notes
- Goals, journal entries (text, including voice note transcripts), voice note
  titles and weekly summaries
- Hour notes (text), habits, study sessions, text templates and calendar feed
  subscriptions

Synced data is stored in **Google Cloud Firestore**, in a location that only
your account can read or write. It is not analysed, not shared, and not used
for anything except showing it back to you. Voice recordings and file
attachments are **not** uploaded in this version; they stay on the device they
were made on.

Things that never sync: your device preferences (language, Face ID lock,
haptics, the launch film), the Vault, and the weather cache.

You can delete your account at any time from **Settings › Account › Delete
account**. That removes the account and everything synced to it from our
systems; the copy on your phone stays until you clear it or remove the app.

---

## Skeypr AI

Skeypr AI is the conversation in Add. You type or say what you want, and it
creates, moves, renames, completes and deletes events and reminders, adds
contacts and writes to your journal. It carries out what you ask on your phone
and tells you what it did.

Skeypr AI only works while you are signed in, and **it is off until you say
yes**. After you sign in, Skeypr asks once, naming who your words go to. You can
turn it on or off at any time in **Settings › Privacy & AI**. Without it, Add
uses the parser built into the app, on your phone.

While it is on, what follows goes to Skeypr's server, which runs on **Cloudflare
Workers**, and from there to the AI provider named.

**To Anthropic's Claude API, for the conversation in Add:**

- What you type, or the text of what you say (your voice is transcribed on your
  phone first)
- The earlier turns of that conversation
- The current date, time and time zone, your username, and the names of your
  elements
- The events it reads to carry out your request: title, date, time, length and
  up to 140 characters of the notes
- The reminders it reads: title, date, time, whether it repeats and whether it
  is done
- The contacts it looks up: name, company, first phone number, first email and
  the list they are in

Emails, phone numbers and links you type into Add are replaced with placeholders
on your phone before they are sent. Your journal, hour notes, call notes and
recordings are not sent. Events from calendars you connect are read the same way
as your own. So are sleep and workouts from WHOOP, if you connect it: title and
times only, and only while Skeypr AI is on.

**To Google's Gemini Live API, for Skeypr Voice:** when you start Voice, your
speech is streamed from your phone straight to Google so Skeypr can hear you and
answer out loud, for as long as the conversation is open (ten minutes at most).
Skeypr's server only checks your account and hands your phone a key that works
for that one conversation; the audio does not pass through it. Google also gets
the same calendar details listed above for Add, and the text of both sides of
the conversation. Placeholders are not possible for speech, so a number or
address you say out loud is sent as said. Nothing is recorded or kept on your
phone, and Voice never starts on its own.

**To ElevenLabs, for Skeypr Voice:** Voice can also run on ElevenLabs, a voice
company that turns speech into text and back. When it does, everything in the
paragraph above goes to ElevenLabs instead of Google, the same way: straight
from your phone, for that one conversation, through a link that works once.
ElevenLabs sends the text of what you say to the AI model that writes
Skeypr's answers, and runs no calendar change itself: every change comes back
to your phone and waits for your tap where it would on Add. The audio is not
recorded. ElevenLabs keeps the text of the conversation for two days, so
Skeypr can bill only the minutes you actually talked, then deletes it.

**To Anthropic, for translation:** if you pick a language and your calendar holds
short labels written in another one, the labels (event titles, reminders,
categories and list names, up to 160 characters each) are sent to be translated
for display. This happens only while Skeypr AI is on. The translation is kept on
your phone, and what you wrote stays as you wrote it.

**To Google's Gemini API:** photos, PDFs and contact files you attach in Add, so
the people in them can be read out; and a single phrase with the current date
and time when the conversation is unavailable and the built-in parser cannot
understand it.

Both providers are used on their paid API terms, under which neither Anthropic
nor Google uses what is sent to train or improve their models, and we do not use
your words to train anything either. Each provider may hold what it receives for
a limited time under those terms, for safety and abuse checks. Skeypr's server
keeps a count of how many turns your account has made and what they cost, so
that daily limits can be enforced. It does not keep the text.

If you tell Skeypr to brief your connected assistants, the directions you give
are stored on Skeypr's server until you clear them, so those assistants can
read them.

Turn Skeypr AI off and nothing goes to Anthropic or Google, and sharing with
connected assistants stops. The switch is checked at the moment of sending,
every time. Sync is separate: while you are signed in, your calendar keeps
syncing to your account whether Skeypr AI is on or off.

Voice notes and what you say in Add are transcribed **on your device**. The
transcription model is downloaded once (about 190 MB) from **Hugging Face**; like
any download, their servers see the request and the IP address it came from, and
nothing else. That audio never leaves your phone. Skeypr Voice is the one
exception, described above: there your speech goes to Google or ElevenLabs while you talk.

Languages other than English and Spanish arrive as a pack downloaded from
Skeypr's server the first time you pick one. The request holds none of your
calendar.

---

## Connected assistants

You can connect an assistant you already use (Claude, Grok Bot, Muse,
or anything else that speaks the Model Context Protocol) so that it can see your
week and suggest changes. **Nothing is connected until you connect it**, and the
list of what is connected lives in **Connect**, in Utilities at the top right of
the calendar.

When at least one assistant is connected and Skeypr AI is on, the app shares
**the next fourteen days of your events and reminders, their titles and their
times**, with Skeypr's server, so the assistant can read them without reaching
into your phone. Events from calendars you connect are included. If you allow an
assistant to see contacts, the app also shares **your contacts' names,
companies, titles, first email, first phone, tags, the day you last touched
base, and the list they sit in**, for the people you touched most recently, up
to three hundred. Attachments, addresses, birthdays, your journal, your voice
recordings, and anything outside that fortnight are never included; the server
deletes any other field before storing; and Skeypr never reads your iPhone's
address book.

**Call notes and call logs are their own choice.** They are not shared with
contacts. Only if you tick the separate "call notes" line for an assistant
does the app share **the notes you typed during calls (title, text, who the
call was with and when) and, for each person, the log of your calls, texts,
emails and meetings with the short note on each**: up to two hundred notes of
up to eight thousand characters, newest first. That line starts unticked. An
assistant can read these; no assistant can write, change or delete a note.
**The copy is deleted the moment no assistant may read it**, and "Stop sharing
call notes" in Connect does exactly that. The share happens when what is shared
actually changes, and the app shows you when it last happened. **The copy of
your contacts is deleted the moment no assistant may see it**, and "Stop
sharing contacts" in Connect does exactly that.

The operator of the assistant you connect sees whatever you ask it about, the
same way it sees anything else you type to it. That is their privacy policy, not
ours, which is why connecting one is a deliberate act with a name attached.

**An assistant can never change your calendar or your contacts.** The only
thing it can do is make a suggestion, which arrives in Skeypr as a card that
you confirm or dismiss. Until you tap Confirm, nothing has moved. There is no
tool that can suggest deleting a contact. Skeypr's server keeps a record of
what each assistant asked for and when (the latest two hundred actions), which
you can read and export in Connect, and sums up each week.

**Your approvals.** By default a new assistant is connected only after you
approve it on your iPhone, and a deletion an assistant suggests is applied
only after you approve it; giving an assistant more than it had always asks.
To make that approval, your iPhone creates a key pair and keeps the private
half in its Keychain; our server stores the public half and the name of the
phone. Approving means Face ID or Touch ID on that iPhone, which iOS checks
(Skeypr never sees your face or fingerprint), followed by a signature the
server verifies. A second iPhone can approve only after a day, or after your
first one vouches for it. Your phones, and the approvals they signed, appear
in Connect, and your log records each one.

**Your palm, optionally.** You can bind your account to your palm through
VeryAI's AG9 service. If you do, our server stores the public half of the
key your phone made, an opaque identifier VeryAI assigns to you, and the
signed statements VeryAI returns when you approve something. Your palm image
and its features are collected and kept by VeryAI under VeryAI's privacy
policy, never by Skeypr. With the palm on, the approvals above ask for your
palm as well, never instead. You can remove the palm binding in Connect; while
it is active, removing it asks for the palm too.

**Notifications.** If you allow notifications, the app registers this
iPhone's push token with our server so it can tell you when an assistant is
waiting to connect, has made suggestions, or was refused while paused, and
to send the weekly summary. A notification only says that something is
waiting; what it is about is always read from the server when you open the
app.

Disconnect an assistant and its access ends immediately: its keys stop
working, and anything it had suggested but you had not confirmed goes with
it. Pause it, or all of them, and every call is refused until you resume.
Connections expire after ninety days unless you renew them. Turning Skeypr AI
off, or signing out, stops the sharing too. Deleting your account deletes the
shared fortnight, the shared contacts, the suggestions, your phones' keys and
the record of what was asked.

---

## Calendars you connect

If you switch on calendars from this iPhone (iCloud, or a Google, Exchange or
Outlook account added to iOS), Skeypr reads their events through iOS and shows
them on your week. It never writes to them.

If you sign in to Google Calendar, Skeypr reads the calendars you choose, read
only. Your phone talks to Google directly: the sign-in token stays in the
iPhone's Keychain and does not pass through Skeypr's server. Skeypr's use of
information received from Google APIs adheres to the Google API Services User
Data Policy, including the Limited Use requirements. It is not sold, not used
for ads, and not used to train any model.

Events from either kind of connected calendar (title, time and notes) stay on
the device that connected it and do not sync to your account. Skeypr AI can read
them when you ask it about your schedule, and they are in what a connected
assistant sees. They leave when you switch the calendar
off or disconnect.

---

## Sleep and workouts you connect

If you connect **WHOOP**, Skeypr shows your sleep, naps and workouts on your
calendar, read only. You choose which of those to switch on. This is health
information, so it has its own rules:

- **What is read:** start and end times, whether a sleep was a nap, and the name
  of the sport. Scores, stages, heart rate and strain are not read.
- **Where it goes:** your phone talks to WHOOP directly. Sleep and workouts stay
  on the device that connected WHOOP. They do not sync to your account and are
  never stored on Skeypr's server.
- **Sign in:** WHOOP requires a secret we cannot put in the app, so the sign-in
  step alone passes through Skeypr's server, which keeps nothing. The token stays
  in the iPhone's Keychain. No sleep or workout data passes through it.
- **Skeypr AI:** while it is on and you ask about your schedule, the title and
  times go to Anthropic as described above. Turn Skeypr AI off and they do not.
- **Connected assistants:** they never get your sleep or workouts, even when they
  can read the rest of your calendar.
- **Suggested sleep hours:** Skeypr can offer the hours you usually sleep in
  Settings. Nothing changes unless you accept, and you can go back in one tap.
- **How long:** the last 30 days. Older entries leave your phone on the next
  refresh. Disconnect WHOOP and all of it leaves, an accepted sleep suggestion
  goes with it, and Skeypr asks WHOOP to end its access.

If you turn on **Apple Health**, Skeypr shows your sleep, naps and workouts on your
calendar, read only. You turn it on, and iOS asks you what Skeypr may read. Nothing
in the app needs it.

- **What is read:** the start and end times of your sleep and workouts, and the
  type of workout. Stages are used only to join one night together. If you turn it
  on inside the Vault, also resting heart rate, heart rate variability, steps and
  active energy, day by day, only while the Vault is open. Nothing else in the Apple
  Health app is read, and Skeypr never writes to it.
- **What Skeypr does with it:** shows it beside your calendar. It gives no scores
  or advice and draws no conclusions.
- **Where it goes:** nowhere. Skeypr reads it live and holds it in memory while the
  app is open. No copy is saved, on your phone or anywhere else. It does not sync
  to your account, reach Skeypr's server or go into iCloud or a backup through
  Skeypr, and it is not in your data export, a notification or a widget.
- **Skeypr AI and assistants:** neither ever sees it, whatever your settings are.
  It is not sent for translation.
- **What is saved:** that you turned this on, and any suggested sleep hours you
  accept. Both stay in this iPhone's Keychain and do not move to another device.
- **To stop:** turn off the switch, which also drops accepted hours, or change access
  in the iOS Settings app under Privacy & Security, Health.

Skeypr never uses this information for advertising or to train any model, and
does not sell it. Skeypr is not a medical device and gives no medical advice.

---

## The Vault

The Vault is a PIN protected space on one iPhone. You choose what goes in.

- **Rambles you move in:** the text and the recordings leave your phone's ordinary
  storage and your account, including your other devices, through the normal sync
  delete. They are sealed in a file only this iPhone can open.
- **Where it goes:** nowhere. The Vault is not synced, not backed up by iCloud or a
  computer, and not in your data export. Skeypr AI, connected assistants and
  translation never see it.
- **It cannot be recovered:** Skeypr holds no copy and no key. If you forget the PIN,
  lose this iPhone, delete the app or restore to another iPhone, it is gone.
- **Older copies:** a backup of your iPhone made before you moved a ramble may
  still hold it until that backup is replaced.
- **To leave:** move a ramble back, delete it, or use Forgot PIN, which deletes
  everything in the Vault. Clearing Skeypr's data or deleting your account deletes it too.

---

## Weather and calendar feeds

Weather is off by default. If you turn it on, Skeypr sends **coarse coordinates,
rounded to roughly a kilometre, and nothing else** to Open-Meteo, a free weather
service. Skeypr reads your location only while the app is open, only to ask for
that forecast, and keeps no location history.

If you add a calendar feed (a Canvas feed, a shared Google or Outlook calendar,
any `.ics` link), Skeypr fetches that URL from your own provider directly. The
link itself is the credential, so it is kept in your phone's storage and, when
you are signed in, synced to your account so your other devices can refresh it
too. Your provider sees the request and the IP address it came from.

A new install starts with one feed: the public holiday calendar for where your
phone is set, which Skeypr fetches from Google. Google sees the request and the
IP address it came from, and nothing else. You can remove it in **Connect ›
Calendars**.

---

## The Skeypr website

If you enter your email address in the waitlist form at skeypr.com, we store
that address, the date and time, and the fact that it came from skeypr.com, in
Google Cloud Firestore. We use it to email you about Skeypr; every email has an
unsubscribe link, and you can ask us to delete it. The waitlist is separate from
app accounts.

---

## Who else is involved

- **Apple**: distributes the app and provides Sign in with Apple. Reports crash
  and usage information to us in aggregate.
- **Google**: Firebase Authentication and Cloud Firestore for accounts and
  synced data; Sign in with Google and Google Calendar, if you choose them; the
  Gemini API for Skeypr AI attachments and single phrases; the public holiday
  calendar.
- **Anthropic**: the Claude API behind the conversation in Add and translation
  (Skeypr AI), on paid terms that forbid training on what is sent.
- **VeryAI (AG9)**: only if you bind your palm for approvals; the scan
  happens in their app, under their policy, and we hold only an opaque id.
- **Cloudflare**: runs Skeypr's server.
- **Open-Meteo**: weather, if you enable it.
- **WHOOP**: your sleep and workouts, if you connect it. Your phone reads them
  from WHOOP; WHOOP handles your data under its own policy.
- **Hugging Face**: hosts the transcription model you download once.
- **Whoever hosts a calendar feed you add**: only if you add one.
- **The operator of any assistant you connect**: only if you connect one, and
  only what you ask it.

Skeypr contains **no advertising and no third-party analytics or tracking
software**. We do not sell your information and do not share it with anyone for
their own purposes.

---

## What we keep, and for how long

| What | Where | How long |
|---|---|---|
| Everything on the device | Your phone only | Until you clear it or remove the app |
| Synced data | Google Cloud Firestore, under your account | Until you delete the account |
| Account id and email | Firebase Authentication | Until you delete the account |
| Skeypr AI usage counts and cost | Skeypr's server | Rolling; purged when you delete the account |
| Directions you gave your connected assistants | Skeypr's server | Until you clear them or delete the account |
| The fortnight shared with a connected assistant | Skeypr's server | Replaced on each share; deleted when the last assistant is disconnected or the account is deleted |
| Suggestions from an assistant, and the record of what it asked | Skeypr's server | Pending suggestions expire after 7 days; the record keeps the last 200 calls |
| Sleep and workouts from WHOOP | The device that connected it | The last 30 days; all of it when you disconnect |
| Rambles in the Vault | Sealed on one iPhone | Until you move or delete them, or the iPhone or PIN is lost |
| Sleep and workouts from Apple Health | Not stored. Stays in the Apple Health app, read into memory while Skeypr is open | Gone when the app closes or you turn it off |
| Weather forecasts | Cached on your phone | About 30 minutes, or until you turn weather off |
| Waitlist email address (website) | Google Cloud Firestore | Until you ask us to remove it |

## Your choices

- **Don't sign in**: the app is a complete calendar without an account.
- **Turn Skeypr AI off**: Settings › Privacy & AI. Nothing goes to Anthropic or
  Google.
- **Sign out**: stops syncing; your data stays on the phone and in the account.
- **Delete your account**: Settings › Account. Everything in the account is
  removed from our systems.
- **Disconnect an assistant**: Connect. Its access ends immediately, and the
  sharing stops when the last one is gone.
- **Switch a calendar off or disconnect it**: Connect › Calendars. Its events
  leave Skeypr.
- **Turn weather off**: Settings. The cache is deleted with it.
- **Ask us anything, or to delete anything**: email the address below.

## Children

Skeypr is not directed at children under 13, and we do not knowingly collect
information from them.

## Changes

If this policy changes, the date at the top changes.

## Contact

Questions, or want something deleted? Email **eli@skeypr.com**.
