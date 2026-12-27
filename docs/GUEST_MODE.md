# Guest mode and recovery

Open the dashboard without signing in to try StudyPod. Guest notebooks belong to the guest ID in that browser profile on that site. Signing in or creating an account does not migrate them. Features that use the API or a hosted provider can still send selected content for processing.

**Cloudflare preview** — Use test accounts and sample files only. The Worker forwards API requests to a separate Render backend. A preview account cannot open a library from your local server or another deployment. Keep personal sources and database backups off the preview.

## Keep a copy of your work

Do this while you can still see the notebook, before clearing site data, changing browser profiles or ending a private browsing session.

1. Keep the original source files. Copy any important text or Studio results you need independently.
2. Open the notebook in **Studio** and find **Saved episodes**. Expand the list if necessary. For each episode, choose **Download**, wait for preparation, then choose **Download file**. Play the saved file outside StudyPod to confirm it works.
3. In **Profile → Backup**, choose the download for your session. Keep the JSON private. It contains notebooks, source records, notes and chat. Audio is separate.
   - **Download account notebooks** saves records from the signed-in email account. The file excludes your profile and preferences. There is no account import. PIN-only sessions cannot download account notebooks.
   - **Download guest notebooks** saves only the current guest's records in this browser.

### Keep audiobook sections

In a browser that supports folder access, start on section 1 and choose **Save whole book to folder**. Each finished section gets a numbered WAV file. The player previews one section at a time.

If you cancel, leave the tab and audiobook panel open. Choose **Resume saving from section …** to continue in the same folder. After a reload, check which files play, select the first missing section and continue in a new folder. Keep both folders until you have checked every section. On browsers without folder access, download one section at a time.

## Copy guest notebooks to an account

1. [Back up your work](#keep-a-copy-of-your-work) first. Keep the original browser profile and site open.
2. Sign in to your standard account on that same site and browser profile. Open **Profile → Backup → Review guest notebooks to copy**.
3. Check the destination account and select your notebooks. Review the size and any omitted citations. If the selection exceeds 5 MiB, select fewer notebooks. A source needs saved text to copy.
4. Choose **Copy to account**. Open a copied notebook and follow a citation to check the passage. Signing out takes you back to your guest library with its original usage.

This is a one-time copy. Repeating it skips previously copied notebooks, including subsequent edits. Source text, notes and chat move across with citations that can be matched to an exact passage. Links, source metadata, original files and recordings stay behind. Download each episode separately.

## Restore a guest backup

Use a browser profile with an **empty local library**. As a guest, open **Profile → Backup → Restore guest notebooks** and select the guest JSON file. StudyPod checks that the records belong to one guest and links them to the current guest ID. It rejects incompatible or ambiguous backups. Restoring does not reset guest allowances. Preserve the original browser data until you have checked the restored notebooks.

## If a notebook or episode is missing

- **Guest library** — Return to the original browser profile and the exact same site, including protocol, host and port. For example, localhost and the preview have separate storage. Check the dashboard while signed out. Avoid clearing site data.
- **Signed-in library** — Return to the original deployment and account. Keep server database backups separate. Guest restore cannot read them or account JSON.
- **Audio** — In the original library, use **Open episode** or **Resume in Studio** on the dashboard, or open the notebook's saved episodes. If the audio bytes are gone, the episode title and JSON export cannot reconstruct them. Check your downloads before deleting any entry.

## Guest limits

The [guest settings](../src/lib/utils/contextUtils.ts) define these allowances. Availability of generation features also depends on the configured services.

| Feature | Guest allowance |
| --- | --- |
| Notebooks | 3 |
| Sources | 5 per notebook |
| Chat messages | 20 per notebook |
| Podcasts | 1 per notebook |
| Flashcards | 10 per notebook |
| Quizzes | 2 per notebook |

## Data persistence

| Data | Browser storage |
| --- | --- |
| Guest identity and usage | `guest_id` and `guest_mode_data` in localStorage. When available, IndexedDB also stores the usage ledger under `studypod:guest-usage:<guest_id>`. |
| Local library | `notebooks`, `sources`, `notes` and `chat_messages` in localStorage. Notebook visibility depends on the stored owner ID. |
| Saved episode records | `studypod:studio:guest:<guest_id>:podcasts` in localStorage, including each episode's `audio_blob_id`. |
| Guest episode audio | IndexedDB database `insights-lm-audio-db`, store `audio-blobs`, keyed by `audio_blob_id`. |

[GuestContext](../src/contexts/GuestContext.tsx) restores usage and rejects migration. [Podcast history](../src/hooks/usePodcastHistory.ts) loads guest audio from IndexedDB and signed-in audio from the account API. Clearing one store can leave records in another without the identity or audio needed to use them.
