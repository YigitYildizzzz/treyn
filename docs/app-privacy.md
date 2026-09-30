# App Store privacy labels — draft

What to answer in App Store Connect → App Privacy, worked out from what the code actually
stores. Written 28 September 2026. Recheck before every release that adds a data type.

Privacy policy URL: `https://www.treyn.app/privacy`

## Tracking

**No.** TREYN does not track anyone across other companies' apps or websites. There is no
advertising SDK, no data broker, and nothing is shared for advertising, so the app never
shows the App Tracking Transparency prompt.

## Data collected

Every type below is **linked to the user**: it lives in their account. None is used for
tracking. The only purpose for all of them is **App Functionality**. Nothing is collected for
analytics, advertising, personalisation or "other purposes".

| Apple's category | Data type | What it is in TREYN | Where it is kept |
|---|---|---|---|
| Contact Info | Email Address | The sign-in address | `users.email` |
| Contact Info | Name | The display name if they set one, and passenger names inside the documents they forward | `users.display_name`; forwarded documents (deleted 30 days after confirmation) |
| User Content | Emails or Text Messages | Booking emails forwarded to their import address | `import_jobs.raw_text` |
| User Content | Other User Content | Travel records, trip titles, notes, forwarded PDFs and images | `journeys`, `segments`, `stays`, `documents` |
| Purchases | Purchase History | App Store subscription state, and what trips cost when they confirm a price | `entitlements`, `payments` |
| Identifiers | User ID | Account id, and the import address that routes mail to it | `users.id`, `users.import_address` |

### Not collected

The following need an explicit **No**:

- Location, both precise and coarse. Places in the archive come from the bookings a person
  sends. They are user content, not the phone's location, and the app never asks for
  location access.
- Contacts, Health, Fitness, Financial Info (card numbers, bank details), Sensitive Info,
  Browsing History and Search History.
- Usage Data and Diagnostics. There is no analytics or crash-reporting SDK.
- Device ID. No IDFA, and no IDFV sent to the server.
- Photos. The app only *saves* a share card to Photos, and only when the person chooses
  "Save Image". Nothing is read from the library.

### Judgement calls

- **Sign-in network.** `login_codes.request_ip` keeps the requesting network cut to a
  `/24` (IPv4) or `/48` (IPv6) prefix, for 24 hours, to investigate abuse. A truncated
  prefix does not identify a person or a device, and Apple's form has no type for it. The
  honest answer is to leave it out of the labels and describe it in the privacy policy,
  which already mentions logs kept for abuse investigation.
- **Gmail connection.** Not offered in the app yet (it shows "In review"). When it ships,
  mail read through it is still "Emails or Text Messages", which is already declared.

## Third parties that process data for us

These are processors acting on our behalf, not "third-party partners" in Apple's sense.
Their collection is ours, and it is covered by the table above. The policy and the app
name them.

| Processor | Why | What it sees |
|---|---|---|
| Anthropic | Reading forwarded bookings (Claude API) | The text of each booking, **only after the person allows it in the app** (guideline 5.1.2(i)) |
| Mailgun | Receiving forwarded email | Messages sent to import addresses |
| Resend | Sending sign-in codes | The address a code is sent to |
| Railway | Hosting and database | Everything above, stored |
| Apple | Subscriptions | Purchase records |

## Other App Store Connect answers that follow from this

- **Export compliance:** the app uses only standard HTTPS, so it is exempt.
  `ITSAppUsesNonExemptEncryption = NO` is set in the build, and App Store Connect will not
  ask per build.
- **Sign-in required:** yes. Use the demo account in `~/Desktop/TREYN-App-Review-Demo-Hesabi.txt`.
- **Account deletion:** in the app, Account → Delete account (guideline 5.1.1(v)).
- **Age rating:** 16+, set on 30 September 2026. The questionnaire has no objectionable
  content and produces 4+, but the terms say "You need to be at least 16". Apple's own form
  says to override upward when a EULA has an age requirement, so the last step uses
  "Override to Higher Age Rating" → 16+. On iOS versions before 26, which have no 16+
  tier, the store shows 17+.
- **Third-party AI:** the review notes should say bookings are read by Anthropic's model,
  only after the in-app permission. The demo account's trips are already filed, so a
  reviewer can see the app without granting it.
