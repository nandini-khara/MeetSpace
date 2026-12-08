# MeetSpace — live classroom setup

This project uses React/Vite, Node.js/Express, PostgreSQL and LiveKit. Meeting rooms use real-time WebRTC media through LiveKit; the browser never receives the LiveKit API secret.

## Requirements

- Node.js 20+
- PostgreSQL 15+
- A LiveKit Cloud project with room APIs and Egress enabled
- An S3-compatible bucket for MP4 room recordings (AWS S3 is supported)
- HTTPS in production (camera and microphone permissions are restricted on insecure origins; localhost is allowed for development)

## 1. Create the database

Create a PostgreSQL database named `yoom_meetspace`, then run the complete `server/schema.sql` file against it. If you already created the database for an earlier version, run the updated schema again; its `CREATE TABLE IF NOT EXISTS` statements add the new recording and whiteboard tables without replacing existing users or meetings.

## 2. Configure the backend

Copy `server/.env.example` to `server/.env` and set:

- `DATABASE_URL`, `JWT_SECRET`, and `OTP_HASH_SECRET`
- SMTP settings if you want email verification codes delivered by email
- `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` from your LiveKit project
- `RECORDING_S3_BUCKET`, `RECORDING_S3_REGION`, `RECORDING_S3_ACCESS_KEY`, and `RECORDING_S3_SECRET_KEY`
- `RECORDING_S3_ENDPOINT` only for a compatible non-AWS S3 provider

**Recording is intentionally required for starting a class.** The host start endpoint returns a clear configuration error rather than silently opening an unrecorded room if the S3 recording destination is missing. LiveKit Egress must be enabled and able to write to the configured bucket.

Configure your LiveKit project's webhook destination as:

`https://YOUR_API_HOST/api/livekit/webhook`

The webhook updates each recording from `processing` to `ready` or `failed` after Egress finishes. The API host must be publicly reachable by LiveKit for this callback.

Never commit or share `server/.env`. The ZIP intentionally does not include it.

## 3. Apply the updated database schema

Run `server/schema.sql` against the existing `yoom_meetspace` database again. It is safe to re-run and adds the `meeting_chat_messages` table/index needed for persistent chat.

## 4. Install dependencies

In the project root:

```bash
npm install
```

In a second terminal:

```bash
cd server
npm install
```

## 5. Run locally

Terminal 1, backend:

```bash
cd server
npm run dev
```

Terminal 2, frontend:

```bash
npm run dev
```

Open `http://localhost:5173`. Vite and the API listen on all network interfaces for local-network testing. When you create a meeting from `localhost`, the development API attempts to detect the host computer's private LAN IPv4 address and places it in the generated invite link (for example `http://192.168.1.20:5173/meet/CODE`). If network-interface detection is unavailable, replace `localhost` in the copied link with the host computer's LAN IP. The frontend automatically targets the API on the same hostname at port 4000. Allow ports 5173 and 4000 through the host computer's firewall. Browsers generally require HTTPS (or localhost) for camera/microphone access; an HTTP LAN IP may allow joining but block media permissions. For remote participants or camera testing on other devices, use an HTTPS deployment or secure tunnel and set `CLIENT_ORIGIN` / `VITE_API_URL` to those public addresses.

For local testing, use `DEV_SHOW_OTP=true` only in development if SMTP is not configured. The code is printed in the backend terminal. Disable it in production.

## Classroom behaviour

- **Create & start:** the teacher starts a LiveKit room and server-side composite MP4 recording (audio + video) before receiving the host token.
- **Join link:** each participant signs in to their own MeetSpace account, opens the invite URL, and receives a room-scoped LiveKit token. Guest/anonymous joining is not enabled in this version.
- **Audio/video/screen share/chat:** provided by LiveKit. Camera, microphone and screen share work on HTTPS origins (including Cloudflare Tunnel) or localhost. The Vite development server accepts changing Cloudflare quick-tunnel hostnames; do not use this development setting as a production server.
- **Chat history:** messages are now saved in PostgreSQL with sender name and timestamp. New joiners load the full class chat history.
- **Teacher moderation:** the room owner can mute/unmute or remove another participant. In LiveKit Cloud, enable **Admins can remotely unmute tracks** in project settings to permit teacher-initiated unmute.
- **Whiteboard:** teacher drawing and erasing are synchronized to connected participants. The teacher's board is exported as a PDF automatically before the host ends the class; the teacher can also save it manually. PDFs are stored under `server/uploads/whiteboards` and their metadata is in PostgreSQL.
- **Leave:** leaving disconnects only that participant. It does not end the room or stop recording.
- **End class:** only the teacher can end the class. The API stops Egress, deletes the LiveKit room, and marks the meeting ended. Other participants are disconnected. The recording appears in the library after the Egress webhook confirms completion.

## Important deployment notes

- Use a persistent disk/volume for `server/uploads/whiteboards`; otherwise whiteboard PDFs may be lost when the server is redeployed.
- Keep the S3 bucket private. The API creates authenticated, 15-minute signed playback URLs for recordings after the LiveKit webhook marks the MP4 as ready.
- The frontend and API must use HTTPS in production, and `CLIENT_ORIGIN` must match the deployed frontend origin.
- Do not deploy the sample `.env.example` values. Replace all secrets with unique production values.


## Local camera/microphone testing before recording storage is configured

For development only, add `ALLOW_UNRECORDED_TEST=true` to `server/.env` and restart the backend. This lets the teacher start a LiveKit room and test camera, microphone, screen sharing and participant joining without S3 recording. The room header explicitly shows `TEST MODE — NOT RECORDED`. This is not suitable for real classes. Remove this setting and configure the four `RECORDING_S3_*` values before using real classes; with storage configured, recording starts automatically when the teacher starts the room.

## Delete a scheduled meeting

Open **Upcoming** and use the trash icon beside a meeting that is still scheduled. Live meetings cannot be deleted from the schedule; the teacher must use **End class for everyone**.


## Cloudflare Tunnel testing

Start the frontend and backend locally first, then open a third PowerShell window and run:

```powershell
cloudflared tunnel --url http://localhost:5173
```

Use the HTTPS `https://....trycloudflare.com` URL printed by Cloudflare as the public meeting URL. Create the meeting while using that public URL, then copy the invite link from the room. The API now recognizes the Cloudflare HTTPS origin and uses it when building meeting links. The Vite proxy forwards `/api` requests to the local backend on port 4000, so only the frontend port 5173 needs to be exposed by the tunnel.

For each new quick tunnel, Cloudflare may generate a different hostname. Restart Vite if it was already running before changing the tunnel URL. Keep the tunnel and both app servers running for the entire class.

## Local data and recording limitation

Whiteboard PDF exports and their PostgreSQL metadata are stored on this computer under `server/uploads/whiteboards`. Chat history is stored in your local PostgreSQL database.

**MP4 meeting recordings are not yet stored locally by this project.** The current recording implementation uses LiveKit Egress with S3-compatible storage (and the current `.env.example` settings). `ALLOW_UNRECORDED_TEST=true` allows a live test but does not create an MP4. To record to local disk, the deployment needs a self-hosted LiveKit Egress service configured with a shared local output directory and matching server-side file-serving/record indexing; LiveKit Cloud Egress cannot write directly into this computer's filesystem. Do not assume the recording archive is local until that separate Egress setup is completed.

## Scope of this focused update

This update includes: a single whiteboard navigation entry, a right-side participant list with host moderation controls, a six-tile meeting display limit, a bounded scrollable whiteboard, PostgreSQL-backed chat history with sender/time, Cloudflare quick-tunnel host/link handling, and the associated database migration.

The following requested workflows are **not yet implemented in this package**: waiting-room admission after a grace period, permission-based rejoin requests for participants, host rejoin while another participant remains, automatic end-on-last-participant-left, an ongoing-classes dashboard with join requests, per-session attendance counts, and fully local MP4 recording. These require additional server-side room-presence/admission state and LiveKit webhook handling; they are not safely simulated by front-end-only changes.


## Meeting history and auto-end update

After updating this version, run the updated `server/schema.sql` against the same PostgreSQL database. It adds `meeting_participant_attendance`, which records distinct users who joined a class and supplies the participant totals shown in Previous classes and Ongoing meetings. Keep the LiveKit webhook URL configured as `/api/livekit/webhook` and subscribe it to `participant_joined`, `participant_left`, `room_finished`, and `egress_ended`; `room_finished` automatically marks a class ended after the room becomes empty.
