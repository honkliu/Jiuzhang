# KanKan - Real-time Messaging Application

A full-stack real-time messaging application built with React, .NET Core, SignalR, and MongoDB.

## 🚀 Features

### Phase 1 (MVP - Current)
- ✅ Email-based authentication (registration, login, password reset)
- ✅ 1-on-1 real-time messaging
- ✅ Message delivery status and read receipts
- ✅ Typing indicators
- ✅ User online/offline status
- ✅ Room calls: anonymous multi-party video/audio (WebRTC mesh); see [Room calls](#-room-calls)

### Planned Features
- Group chats with admin management
- Rich media support (images, videos, voice messages, files)
- Message reactions and replies
- Contact management with friend requests
- User profiles and settings
- Social timeline (Moments)
- Push notifications

## 📋 Tech Stack

### Frontend
- **React 18** - UI library
- **TypeScript** - Type safety
- **Redux Toolkit** - State management
- **Material-UI** - UI components
- **SignalR Client** - Real-time communication
- **Axios** - HTTP client
- **React Router v6** - Routing

### Backend
- **.NET 9** - Framework
- **ASP.NET Core Web API** - RESTful API
- **SignalR** - WebSocket server
- **MongoDB** - NoSQL database
- **Local/Cloud Storage** - Media storage
- **JWT Authentication** - Security
- **BCrypt.NET** - Password hashing

### Infrastructure
- **MongoDB** - Database
- **Docker** - Containerization

## 📁 Project Structure

```
KanKan/
├── client/                 # React frontend
│   ├── public/
│   ├── src/
│   │   ├── components/     # React components
│   │   │   ├── Auth/       # Authentication components
│   │   │   ├── Chat/       # Chat components
│   │   │   ├── Contacts/   # Contact management
│   │   │   ├── Moments/    # Social timeline
│   │   │   ├── Profile/    # User profile
│   │   │   └── Shared/     # Shared components
│   │   ├── services/       # API services
│   │   ├── store/          # Redux store
│   │   ├── hooks/          # Custom hooks
│   │   ├── types/          # TypeScript types
│   │   └── utils/          # Utility functions
│   └── package.json
│
├── server/                 # .NET Core backend
│   ├── Controllers/        # API controllers
│   ├── Hubs/              # SignalR hubs
│   ├── Services/          # Business logic
│   ├── Repositories/      # Data access
│   ├── Models/            # Data models
│   ├── Middleware/        # Custom middleware
│   └── KanKan.API.csproj
│
├── Architecture.md         # System architecture documentation
└── README.md              # This file
```

## Client UI conventions

- Reuse [shared layout styles](client/src/styles/appLayout.ts) for header offsets,
  page gutters, and page/section heading roles. Keep intentional content-width
  differences between screens.
- Use the [theme foundation](client/src/skins/foundation.ts) control sizes:
  small 32px, medium 36px, large 40px. Icon glyphs may be smaller, but their
  interactive targets should not shrink below 32px.
- Use palette-aware `bgcolor`/`backgroundColor` for MUI palette tokens and the
  selected skin's link color. Preserve colors belonging to authored documents.
- Keep button state colors in the theme foundation. Its state callbacks replace
  legacy skin rules rather than deep-merging mismatched text/background pairs.
  Standard button labels target 4.5:1 contrast on their defined surfaces, with
  stronger hover feedback, pressed feedback, and a keyboard-focus outline.
  Custom image/game controls must pair their own foreground and background states.
- Rich-text toolbar controls use Tiptap CSS variables, not MUI buttons. The theme
  foundation also maps those variables for text, icons, interaction states, and
  body-portaled menus/popovers. Keep this bridge scoped to editor UI classes;
  never recolor authored document text, highlights, or color swatches.
- Use [ConfirmDialog](client/src/components/Shared/ConfirmDialog.tsx) for destructive
  confirmations. Async callbacks must reject on failure so the dialog can show
  feedback and remain open for retry; dismissal and duplicate submission are
  blocked while an action is pending.
- Keep UI labels and feedback in the English/Chinese
  [language dictionaries](client/src/i18n/LanguageContext.tsx). A failed load is
  not an empty result: show an error and offer retry where appropriate.
- Keep mobile action bars in page flow with safe-area padding so they do not
  cover scrollable content.

## Music library

- Tracks are grouped by album and directory. A full-width directory heading and
  album-play button appear once above each group's individual track rows.
  Track columns are Track, Categories, Performer; there are no album or directory
  columns. Hover truncated names to see the full text.
- Directory headings use a folder icon, a stronger title band, and a separate
  album-play control. Lighter track labels are indented beneath them with tree
  connectors, making parent/child ownership explicit. Directory and song rows
  share the same compact height: mobile measures the available table height and
  divides it by 21.6 (header plus 20.6 content rows), while desktop retains its
  32-36px viewport-adjusted rows. Mobile uses a `100dvh` page with fixed header,
  search and footer space plus safe-area padding; row icons, buttons and chips
  shrink to fit so the complete page fits one screen as browser controls resize.
  This dense mobile layout trades smaller touch targets for showing all 20.6 rows.
  Desktop toolbar/gaps and reserved player space are smaller
  so twenty rows and pagination fit a 900px-tall desktop viewport without page
  scrolling, including during playback. Long directory titles use single-line
  ellipsis with the full name available on hover.
- Selecting a song row or directory shows a persistent theme-colored highlight,
  title color, and left accent without changing row geometry. Song rows can also
  be selected with Enter/Space; selection alone does not start playback. Playback
  buttons select their song/directory. Selection survives filtering and pagination,
  is distinct from hover/focus, and never highlights unrelated off-page rows.
- The single-row toolbar contains search, category selection, and an expand/collapse
  all button, with compact 32px desktop/36px mobile inputs and minimal outer padding.
  Directories start collapsed; clicking a directory heading (or using
  Enter/Space) toggles only that directory. Its playback button never toggles it.
  Global toggling applies to all pages and returns to page one. A nonempty search
  or category selection (from the dropdown or a song's category chip) temporarily
  expands matching directories to reveal their songs. Clearing both search and
  category restores the prior expansion state, except a chosen result's directory
  stays expanded. Clicking a song title/play button, album play button, or expanding
  a filtered directory selects it: clearing a filter opens that directory's page
  and brings its heading into view if it still matches. Clearing just one keeps the other
  filter's matches expanded. Manual toggles during filtering affect only those
  results, and changing either filter expands its matches again. Individual
  states persist across pagination. Collapsing intentionally removes track
  space and recalculates pagination, without changing filters or playback queues.
- Pagination allows at most 20 **visible rows** per page: each directory heading
  counts once, and only expanded tracks count. Expanding a directory keeps it
  in place and fills the remaining space with its matching songs. Remaining songs
  continue on subsequent pages, with their heading repeated at the top of each
  continuation page (also counted toward the 20-row limit). Once those songs end,
  subsequent directories fill the remaining space on that page. This applies
  equally to directories with more than 20 songs; only the last page may be short.
  Every page reserves space for all 20 rows, filling shorter lists with empty
  grid rows aligned with the table columns. Headers, song rows and empty rows
  share vertical column dividers; directory headings still span the full width,
  so playback and page controls stay at the same bottom position. Padding rows
  are non-interactive, hidden from assistive technology, and excluded from counts.
  This also
  applies to small catalogs, collapsed directories, filtered and empty results.
  An additional clipped 0.6-row previews the next directory or song without
  adding to the 20-entry limit or counts. When entry 20 is expanded, this preview
  shows its first song (skipping the continuation heading); the next page still
  repeats the heading and shows the song normally. Previews are display-only and
  use the same rendering as real rows: folder colors/icons and song indentation,
  play icons and category chips, with the top 60% of the normal row visible.
  The row viewport clips without internal scrolling, so category changes and
  selection focus always leave twenty complete rows above the bottom preview;
  the first row is never cropped to expose the end of the preview.
  Rendering uses one list of 21 normal row slots in a single table body, clipped
  to 20.6 rows. Unused slots are blank; slot 21 is always display-only. This keeps
  alternating colors continuous: a blank preview matches row 19, not row 20.
  Song tree connectors continue through page boundaries and the preview; only
  the directory's final matching song ends its connector halfway down the row.
  Previews are inert and hidden from assistive technology; the 0.6-row space is reserved on the last
  page too.
  Songs are not repeated. The table's accessible label includes its row range
  and count, including continuation headings but excluding unused space and hidden songs.
  Pages are clamped when collapsing removes later pages.
  Compact pagination buttons stay on one line, including on narrow screens;
  desktop shows the current page, its next neighbor, and the final page, with
  an ellipsis for skipped pages (for example, `20 21 ... 50`). Mobile shows the
  current and final page with the gap ellipsis. Previous/next controls remain;
  the final page number is directly clickable.
  Search/category changes return to the first page unless clearing a filter
  returns to a selected directory. The compact table matches
  the Stocks page, with category content limited to roughly ten Chinese characters
  in width instead of a vertically scrolling virtual list.
- Search reserves its clear-button space; categories are reset with All. Opening a filter
  menu does not lock the page scrollbar or change column widths. While the music
  page is mounted, the body reserves its vertical scrollbar gutter so expanding
  or collapsing directories cannot shift the page horizontally. The table keeps
  its header and a fixed 20-row page footprint across pagination, directory
  expansion/collapse, and searching/filtering;
  clearing a category retains the selected directory and focus just like clearing
  search, without the category menu restoring focus/scroll to the toolbar.
  Pagination remains in place. The compact footer omits visible row-range text
  on both mobile and desktop, placing playback beside pagination.
  Time, progress, playback buttons and page controls share one line,
  with matching 28px control heights and a shared vertical center, including
  touch-device slider styling. The track title is hidden without occupying space
  on mobile.
  without a floating player or volume control. Seeking and elapsed/total time
  remain available; the desktop title is right-aligned next to time and progress.
  Empty playback space is reserved before playback starts so the footer does not move.
  Fixed page-control columns and a balancing desktop spacer, plus fixed time widths,
  keep playback controls and the seek bar from moving horizontally as pages change.
  On desktop, equal flexible columns flank the time/progress/transport cluster
  to center it within the playback area rather than pushing it toward pagination.
  Bottom safe-area padding is retained. Errors appear in a dismissible notification without
  pushing the table down.
- The button next to a track plays only that track (including its CUE segment).
  The button next to the directory plays the entire album in track order, even
  when pagination, a search, or a filter hides some of its tracks.
- Format and track-number fields are not displayed; track numbers still determine
  album playback order. Albums with the same name in different directories stay
  separate.
- Tracks without category tags appear as **Uncategorized / 未分类** and can be
  found using the category filter or category chip. No categories are inferred
  from album names.

Run focused catalog regression tests from `client` with
`node --test tests/musicCatalog.test.cjs`.
With Vite running, the browser layout regression can be run using an existing
Playwright `page`: `await require('./tests/musicLayout.browser.cjs')(page)`.
It uses isolated request fixtures with the real application CSS and skin, checks
desktop/tablet/mobile layout changes to a 1px tolerance, and removes its routes
afterward. No login or backend writes are required.

## 🛠️ Setup Instructions

### Prerequisites
- Node.js 18+ and npm
- .NET 9 SDK
- Docker Desktop (for MongoDB)
- MongoDB (via Docker)

### Environment Variables

#### Client (.env)
```env
VITE_API_URL=<api-base-url>
VITE_SIGNALR_URL=<signalr-url>
```

#### Server (appsettings.json)
```json
{
  "StorageMode": "MongoDB",
  "MongoDB": {
   "ConnectionString": "mongodb://<mongo-user>:<mongo-password>@<mongo-host>:<mongo-port>",
   "DatabaseName": "KanKanDB"
  },
  "Jwt": {
    "Secret": "your-jwt-secret-key-at-least-32-characters",
    "AccessTokenExpirationMinutes": 15,
    "RefreshTokenExpirationDays": 7
  },
  "Email": {
    "Provider": "SendGrid",
    "ApiKey": "your-sendgrid-api-key",
    "FromEmail": "noreply@example.com",
      "FromName": "KanKan"
   },
   "AdminEmails": [
      "alice@example.com"
   ],
   "DomainIsolation": {
      "@yue.com": [
         "@kankan",
         "@admin.com"
      ]
   },
   "DomainVisibility": {
      "@ruoli.com": [
         "@shaol.com",
         "@four.com"
      ]
   }
}
```

`AdminEmails` grants admin privileges scoped to the admin's email domain. For example, `alice@example.com` can manage users in the `example.com` domain only. Admins in the `kankan` super domain can manage all domains.

`DomainIsolation` blocks direct visibility (search/contacts/friend requests/moments/direct chats) from the listed viewer domain to the blocked domains. Group chat invites bypass isolation.

`DomainVisibility` allows two domains to behave like the same domain for direct visibility. It is treated as bidirectional, so a single entry makes both domains visible to each other.

### Installation

#### 1. Clone the repository
```bash
git clone <repository-url>
cd KanKan
```

#### 2. Install frontend dependencies
```bash
cd client
npm install
```

#### 3. Install backend dependencies
```bash
cd ../server
dotnet restore
```

### Running the Application

#### Development Mode

**Terminal 1 - Start Backend:**
```bash
cd server
dotnet run
# API will run on the configured base URL
```

**Terminal 2 - Start Frontend:**
```bash
cd client
npm install 
npm run dev
npm start
# UI will run on the configured frontend URL
```

#### Docker (Linux, user-defined network)

```bash
docker pull mcr.microsoft.com/dotnet/sdk:9.0
docker pull node:20-bookworm-slim
docker network create kankan-net

docker run -d --name kanapi --network kankan-net \
   -v /mnt/data/Jiuzhang/KanKan/server:/server -w /server \
   mcr.microsoft.com/dotnet/sdk:9.0 \
   bash -lc "dotnet restore && dotnet run --urls http://0.0.0.0:5000"

docker run -it --rm --name kanui --network kankan-net -p 80:3000 \
   -v /mnt/data/Jiuzhang/KanKan/client:/app -w /app \
   node:20-bookworm-slim \
   bash -lc "npm install && npm run dev -- --host 0.0.0.0 --port 3000"
```

#### Production Build

**Frontend:**
```bash
cd client
npm run build
```

**Backend:**
```bash
cd server
dotnet publish -c Release
```

## 🗄️ Database Schema

### MongoDB Collections

1. **Users** - User accounts and profiles
2. **UserEmailLookup** - Email -> user id lookup
3. **Messages** - Chat messages
4. **Chats** - Chat metadata (direct and group)
5. **ChatUsers** - Per-user chat summaries
6. **Contacts** - User contacts and friend requests
7. **Moments** - Social timeline posts
8. **EmailVerifications** - Email verification codes (TTL: 10 min)
9. **Notifications** - Notifications (TTL enabled)

See [Architecture.md](Architecture.md) for detailed data models.

## 🔐 Authentication Flow

1. **Registration:**
   - User enters email
   - Server sends 6-digit verification code
   - User enters code + password + display name
   - Account created, JWT tokens issued

2. **Login:**
   - User enters email + password
   - Server validates credentials
   - JWT access token (15 min) + refresh token (7 days) issued
   - Refresh token stored in HTTP-only cookie

3. **Token Refresh:**
   - Access token expires after 15 minutes
   - Client automatically refreshes using refresh token
   - New tokens issued (token rotation)

## 🚀 Deployment

### MongoDB Setup

1. **Pull MongoDB image:**
   ```bash
   docker pull mongo:latest
   ```

2. **Start MongoDB with Docker:**
   ```bash
   docker run -d \
     --name mongodb \
     -p 27017:27017 \
   -e MONGO_INITDB_ROOT_USERNAME=<mongo-root-user> \
   -e MONGO_INITDB_ROOT_PASSWORD=<mongo-root-password> \
     -v mongodb_data:/data/db \
     mongo:latest
   ```

3. **Create database, user, and collections (optional manual bootstrap):**
   ```bash
   docker exec -it mongodb mongosh -u <mongo-root-user> -p <mongo-root-password> --authenticationDatabase admin
   ```

   ```javascript
   use KanKanDB

   db.createUser({
     user: "kankan",
   pwd: "<db-user-password>",
     roles: [ { role: "readWrite", db: "KanKanDB" } ]
   })

   db.createCollection("Users")
   db.createCollection("UserEmailLookup")
   db.createCollection("Chats")
   db.createCollection("ChatUsers")
   db.createCollection("Messages")
   db.createCollection("Contacts")
   db.createCollection("Moments")
   db.createCollection("EmailVerifications")
   db.createCollection("Notifications")

   show collections
   exit
   ```

4. **Configure Application:**
   Update `appsettings.json` with MongoDB connection string:
   ```json
   {
     "StorageMode": "MongoDB",
     "MongoDB": {
       "ConnectionString": "mongodb://<mongo-user>:<mongo-password>@<mongo-host>:<mongo-port>",
          "DatabaseName": "KanKanDB",
          "Initialization": {
             "Enabled": true,
             "SeedTestData": true
          }
     }
   }
   ```

5. **Deploy Application:**
   ```bash
   # Build backend
   cd server
   dotnet publish -c Release

   # Build frontend
   cd ../client
   npm run build

   # Deploy to your hosting platform of choice
   # (Docker, Kubernetes, VPS, etc.)
   ```

## 📊 API Endpoints

### Authentication
- `POST /api/auth/register` - Send verification code
- `POST /api/auth/verify-email` - Verify code and create account
- `POST /api/auth/login` - Login
- `POST /api/auth/logout` - Logout
- `POST /api/auth/refresh-token` - Refresh access token
- `POST /api/auth/forgot-password` - Send password reset code
- `POST /api/auth/reset-password` - Reset password

### Chats
- `GET /api/chat` - Get user's chat list
- `GET /api/chat/{chatId}` - Get chat details
- `POST /api/chat` - Create new chat
- `PUT /api/chat/{chatId}` - Update chat (group name/avatar)
- `DELETE /api/chat/{chatId}` - Delete/leave chat

- `POST /api/chat/{chatId}/hide` - Hide chat for current user
- `POST /api/chat/{chatId}/unhide` - Unhide chat for current user
- `POST /api/chat/{chatId}/clear` - Clear chat history for current user

- `GET /api/chat/{chatId}/messages` - Get messages
- `POST /api/chat/{chatId}/messages` - Send message
- `DELETE /api/chat/{chatId}/messages/{messageId}` - Delete message

### Contacts
- `GET /api/contacts` - Get contact list
- `POST /api/contacts/request` - Send friend request
- `POST /api/contacts/accept/{requestId}` - Accept friend request
- `DELETE /api/contacts/{userId}` - Remove contact

### Media
- `POST /api/media/upload` - Upload file
- `GET /api/media/{fileId}` - Get file

## 📹 Room calls

Agree on a call in chat, then use the room box in the chat header: leave the room id empty and click **加入 / Join** to create a 6-character room, or type a room id someone sent you. An optional token (≤4 lowercase letters/digits) locks the room: the first person in sets it and becomes the creator, and later joiners must use the same token. Everyone in a room is connected to everyone else (full mesh, up to `RoomCall:MaxMembers`, default 6). The call opens filling the page and keeps running while you navigate; the shrink button turns it into a floating window. Drag that window's left or top edge or its top-left corner to resize it (minimum 320×240, and the size is remembered). The layout is the same on every device. The video takes the whole window and is never cropped, and the controls float over it: tap the picture (or move the mouse) to show them, and they fade out after 4 seconds. They stay while connecting, and a muted microphone, a missing camera and reconnecting are always shown. The call starts with one large person and small pictures of the others; tap one to swap it in. Pressing the speaker button again shows the large person alone, and once more brings the small pictures back. The gallery button shows everyone the same size (double-click someone there to show them large). The full screen button also hides the browser's own bars, where the browser allows it (iPhone Safari does not). With more than one camera, the switch camera button moves to the next one (front ↔ back on a phone). The chat is a separate panel, beside the video in a wide window and below it in a narrow one; with the chat closed a new message shows over the video for a few seconds. **💬** opens a text chat for the people in the call. It runs alongside KanKan chat and is not synced with it: messages go peer to peer over a WebRTC data channel, are never stored, and are gone when the call ends. The share screen button (computers only; phones can watch) shows a screen, a window or a browser tab to the others, with its sound when the browser offers it. It appears as one more participant, `<name>'s screen`, which everyone sees large at first. Several people can share at once, and shared screens do not count towards `RoomCall:MaxMembers`. The sharer sees their own screen as a small picture (off at first for a whole monitor, where it would repeat itself), and can pause it: the others keep the last picture and hear nothing until it is resumed. In browsers with Document Picture-in-Picture (Chrome, Edge) a floating window with the other people and the sharing controls opens when the sharer goes to another tab; a button opens it at any time, and it never opens by itself while a whole monitor is shared. Losing the connection to the room ends the sharing, and it does not start again by itself. The AI assistant translates a screen's sound as well; `/screen en` or `/screen zh` in the call chat sets its language (English at first).

**Guests without an account** open `/square` (e.g. `https://talko.eastasia.cloudapp.azure.com/square`) in any browser: enter a name, then start a room (empty room id) or join one. The form opens `/square?room=<id>&token=<token>&name=<name>`, and that link joins the call right away; `token` and `name` are optional (no name means "Guest"). Once joined, the name is dropped from the address bar, so it can be shared as an invite link, and after leaving it is plain `/square`, so a reload does not join again. River's room box opens the same link in a tab, so River has no call code of its own; keep the link format working for released River versions. `/square` is a standalone entry (`src/square.tsx`, picked in `src/main.tsx` by path) that loads only the call UI, in the browser's language (Chinese or English), not the KanKan app, so it needs no server or proxy change: it is served by the normal SPA `index.html` fallback.

- **Signaling:** anonymous SignalR hub `/hub/room` (`server/Hubs/RoomHub.cs`, no login). Methods: `Join(roomId, token, name)` → `{ok, error, roomId, selfId, isCreator, peers, iceServers}`, `Relay(toPeerId, payload)`, `Leave()`. To share a screen, `ShareScreen()` returns a key and a second connection calls `JoinScreen(key, name)`; that member has `screenOf` set to its owner's id and leaves with its owner. Events: `PeerJoined`, `PeerLeft`, `Signal`. Rooms exist only in memory (`Services/RoomCall/RoomRegistry.cs`) and disappear when empty. The server only relays SDP/ICE between members of the same room.
- **Media:** peer-to-peer WebRTC. Browsers connect directly when they can and fall back to a TURN relay otherwise. Both run on a coturn container on talko (Google STUN is blocked in mainland China):
  - STUN `stun:talko.eastasia.cloudapp.azure.com:3478` is the client default (`DEFAULT_ICE_SERVERS` in `roomCall.ts`).
  - TURN is enabled by `RoomCall:TurnUrls` + `RoomCall:TurnSecret` (coturn `use-auth-secret`). `Join` then returns `iceServers` with credentials for that member: username `<expiry>:<memberId>`, password base64(HMAC-SHA1(secret, username)), valid `RoomCall:TurnCredentialHours` (default 12). Keep the secret only in the server-local config, never in git.
  - coturn on talko: container `kanturn` (`coturn/coturn:4.19.2`, host network, config `/mnt/data/coturn/turnserver.conf`, secret `/mnt/data/coturn/secret`). The Azure NSG must allow 3478 TCP+UDP and UDP 49160-49200.
- **Client:** `client/src/lib/roomCall.ts` is a framework-free library. A shared screen is sent by a second `RoomCall` that only sends (30 fps, up to 4K, frames are dropped before sharpness), so viewers need nothing special. River 0.2.1 and older carry their own copy and connect to `/hub/room` directly, so keep hub changes backward compatible. The UI is in `components/RoomCall/` (`RoomCallControl` in the chat header, `RoomCallHost` floating window).
- Production needs the reverse proxy to forward `/hub*` WebSockets (Caddy already does).

## 🧪 Testing

```bash
# Run backend tests (includes the room-call hub/registry tests)
dotnet test tests/KanKan.API.Tests

# Run frontend tests
cd client
npm test

# Run E2E tests (Playwright, fake camera/microphone; needs the API on :5001 and
# `npx vite --port 5173 --strictPort` running; KANKAN_E2E_URL overrides the URL)
npm run test:e2e
```

## 📈 Monitoring

- **Application Insights** - Performance monitoring
- **System Monitoring** - Resource monitoring
- **SignalR Dashboard** - Connection monitoring
- **MongoDB Metrics** - Database performance

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## 📝 License

This project is licensed under the MIT License - see the LICENSE file for details.

## 👥 Authors

- Architecture Team

## 🙏 Acknowledgments

- Inspired by modern messaging platforms
- Built with modern web technologies
- MongoDB database infrastructure

## 📞 Support

For support, email support@example.com or open an issue in the repository.

---

**Version:** 1.0.0
**Last Updated:** 2024-02-03
