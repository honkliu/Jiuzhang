# Architecture — Mirror of Life (镜中人生)

**Version:** 1.0
**Date:** 2026-11-03
**Companion:** [PRD_MirrorOfLife.md](PRD_MirrorOfLife.md)
**Pattern source:** the HoMM game already embedded in KanKan (`server/Controllers/Homm*`, `server/Repositories/Homm`, `client/src/components/Games/Homm`)

---

## 1. Placement in KanKan

Mirror of Life is a **new Games tab entry**, exactly as HoMM is. It adds no new top-level product surface.

```
KanKan client (:80)
 └── /games                      GamesPage (Tetris | Sudoku | Treasure Hunt | Mirror of Life)
      ├── /games/homm/*         existing HoMM app
      └── /games/mirror/*       NEW  MirrorApp
             ├── index          Map (own mirror)        ← default
             ├── onboarding     First-place wizard
             ├── place/:id      360° interior
             ├── friends         Friends' mirrors
             └── friends/:uid   A friend's map
KanKan server (ASP.NET Core, :5001)
 ├── /api/mirror/*               NEW  Mirror*Controller (REST, thin: parse → service → IResult)
 ├── /hub/mirror                 NEW  MirrorHub (SignalR group per place)
 └── MongoDB KanKanDB            MirrorMirrors, MirrorPlaces, MirrorEvents, MirrorMessages, MirrorVisits
```

The HoMM conventions are reused deliberately: one cohesive folder per side, thin controllers that return
`IResult`, a scoped unit of work over Mongo, a shared `WsHub`-style broadcaster, and a typed REST client on
the React side.

---

## 2. Component overview

```
┌──────────────────────────── Client (React) ────────────────────────────┐
│ MirrorApp (mounted under /games/mirror/*)                               │
│   ├── MirrorApi        typed REST client, JWT + one retry on 401        │
│   ├── MirrorSocket     SignalR to /hub/mirror?placeId=&mirrorId=        │
│   ├── MapView          stylised geo map + place/friend markers          │
│   ├── OnboardingFlow   search/tap → place draft → confirm               │
│   ├── PlaceRoom        360 canvas (R3F) + HTML overlay chrome           │
│   ├── ActionBar        action catalogue → play → LifeEvent              │
│   ├── PlaceChat        room-bound messages, posted via Kankan chat      │
│   ├── FriendsPanel     KanKan friends, last place, presence dot         │
│   └── Timeline         Life Events, filtered                          │
└──────────────────────────────────┬─────────────────────────────────────┘
                                   │ HTTPS + WSS
┌──────────────────────────────────▼────── Server (.NET 10) ─────────────┐
│ MirrorController          MirrorMapController    MirrorPlacesController│
│ MirrorActionsController   MirrorSocialController                       │
│         │ all depend on                                                │
│ MirrorService (orchestration)                                          │
│   ├── MirrorDb        scoped unit of work (5 collections)              │
│   ├── ActionCatalog   static action definitions                        │
│   ├── PlaceLookResolver   look ↔ category                              │
│   ├── MirrorAccess    friend/visibility rules (reuses DomainRules)     │
│   ├── PlaceChatBridge  posts into KanKan chats (IChatRepository/... )  │
│   ├── MapGeometry     orbit line, marker layout, place search          │
│   └── MirrorWs        broadcast to / hub                               │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Server data model (MongoDB)

### 3.1 Conventions adopted from HoMM

- Entities live in `KanKan.API.Models.Entities.Mirror`; the BSON convention pack is registered in
  `MirrorBson` at startup (ignore extra elements, enums as strings, Guid as string).
- Ids are `Guid` stored as strings; KanKan user ids stay **strings** (they already are).
- No EF Core, no SQLite. One `IMongoClient` already exists in DI.
- Indexes are created from `MirrorIndexes.CreateAsync(...)`, called by `MongoDbInitializer` next to
  `HommIndexes.CreateAsync`.

### 3.2 Collections

```
MirrorMirrors   (1 doc / user)
MirrorPlaces    (1 doc / place)
MirrorEvents    (1 doc / played action — append-only)
MirrorVisits    (1 doc / (place, visitor, day) — append-only, for "who was here")
MirrorMessages  (1 doc / room-bound chat message — append-only)
```

`MirrorPlaces` are **separate documents, not embedded in the mirror**, because a friend's map, a friend's room,
and the "who was here" feed all query places across users. Geographic/last-check-in lookups need an index on
`(OwnerUserId, Lat, Lng)` and `(Visibility, UpdatedAt)`.

#### Mirror (one per KanKan user)

```jsonc
{
  "_id": "9f2c…",                     // Guid string
  "UserId": "user_abc",               // KanKan user id
  "HomeBuildingPlaceId": "…",         // nullable until onboarding completes
  "DisplayName": "Wei's Mirror",
  "CenterLat": 39.9219, "CenterLng": 116.4432,   // map focal point
  "ShowMeToFriends": true,             // master presence switch
  "OnboardedAt": "2026-11-03T…Z",
  "CreatedAt": "…", "UpdatedAt": "…",
  "Version": 3                         // optimistic concurrency
}
```

#### Place

```jsonc
{
  "_id": "…",
  "OwnerUserId": "user_abc",
  "Name": "My Office",
  "Category": "office",                // office|home|cafe|restaurant|gym|park|street|shop|other
  "Look": "glass_tower",               // building look key from PlaceLookResolver
  "Lat": 39.9219, "Lng": 116.4432,     // ≤ 6 decimals
  "Address": "Galaxy SOHO, Beijing",   // editable text, map-derived default
  "Visibility": "friends",             // public|friends|private
  "IsHomeBuilding": true,
  "OrbitOrder": 2,                     // position in the owner's orbit line, nullable
  "Note": "",                          // owner's private description
  "Reflection": "A place you come back to — 18 coffees since June, often with Wei.",
  "EventCount": 18, "VisitorCount": 4, // maintained counters (see 4.4)
  "CreatedAt": "…", "UpdatedAt": "…", "Version": 2
}
```

#### LifeEvent (append-only; the "play" record)

```jsonc
{
  "_id": "…",
  "PlaceId": "…",
  "ActorUserId": "user_abc",
  "ActionKey": "coffee",
  "Note": "Third cup, needed it",
  "ParticipantUserIds": ["user_abc", "user_wei"],
  "StartedAt": "2026-11-03T08:40:00Z",
  "CreatedAt": "…"
}
```

#### Presence

Presence is stored **on the Mirror document** (one active place per player) rather than a separate
collection — it is a single small mutable field read on every map load:

```jsonc
{
  "PresencePlaceId": "…",            // nullable
  "PresenceSince": "2026-11-03T09:00:00Z",
  "LastCheckInPlaceId": "…",         // survives auto-leave; used for friend markers
  "LastCheckInAt": "…"
}
```

Auto-leave uses `PresenceSince` + last activity timestamp `PresenceTouchedAt`; a hosted ticker (or a lazy
check in `MirrorAccess`) treats presence older than 120 minutes as expired.

#### Visit

```jsonc
{ "_id": "…", "PlaceId": "…", "VisitorUserId": "user_wei", "Day": "2026-11-03", "Count": 2, "LastAt": "…" }
```

Unique index `(PlaceId, VisitorUserId, Day)` with an upsert, so "who was here" is a cheap index scan.

#### PlaceMessage

```jsonc
{
  "_id": "…", "PlaceId": "…",
  "SenderUserId": "user_abc", "RecipientUserId": "user_wei",
  "Body": "Come sit by the window",
  "ChatId": "chat_456", "MessageId": "msg_789",   // ids in KanKan's own chat store
  "CreatedAt": "…"
}
```

`ChatId` / `MessageId` are the bridge keys so the room's timeline can deep-link into KanKan chat.

### 3.3 Indexes

| Collection | Index | Purpose |
|---|---|---|
| MirrorMirrors | unique `UserId` | one mirror per user |
| MirrorPlaces | `OwnerUserId` | my map |
| MirrorPlaces | `OwnerUserId + Category` | filter |
| MirrorPlaces | `(Lat, Lng)` 2dsphere-ish geohash prefix `GeoCell` | place search / viewport query |
| MirrorEvents | `PlaceId + StartedAt` desc | place memory |
| MirrorEvents | `ActorUserId + StartedAt` desc | timeline |
| MirrorEvents | `ParticipantUserIds + StartedAt` desc | "with me" |
| MirrorVisits | unique `PlaceId + VisitorUserId + Day` | who was here |
| MirrorMessages | `PlaceId + CreatedAt` desc | room memory |
| MirrorMessages | `SenderUserId + RecipientUserId + PlaceId` | pair chat reopen |

### 3.4 Place search without a third-party API

Search resolves names using a **local place catalogue** seeded from KanKan's own data plus a curated
city list (city centre + bounding box + common landmark names in English and Chinese). Phase A ships a
catalogue table `server/Domain/Mirror/PlaceCatalogue.cs` (e.g. *Beijing · Galaxy SOHO · 39.9219,116.4432 · office*,
*Shanghai · Lujiazui …*). Typing searches name/alias with a simple contains + trigram score. If no match,
the user keeps the map pin and types a free-text name.

> This keeps the slice free of API keys, quota, and licensing. A real geocoder can be added later behind the
> same `IPlaceSearch` interface without touching the client.

---

## 4. Server services

### 4.1 `MirrorDb` — scoped unit of work

Deliberately simpler than `HommDb`: there is no cross-user game aggregate. Each collection is a typed
`IMongoCollection<T>` plus an optimistic `Version` filter on update:

```csharp
public sealed class MirrorDb
{
    public IMongoCollection<Mirror>  Mirrors  { get; }
    public IMongoCollection<Place>   Places   { get; }
    public IMongoCollection<LifeEvent> Events { get; }
    public IMongoCollection<Visit>   Visits   { get; }
    public IMongoCollection<PlaceMessage> Messages { get; }

    public Task<Mirror> EnsureMirrorAsync(string userId);     // create on first visit
    public Task<bool> TryUpdateMirrorAsync(Mirror m);          // Version-checked replace
    public Task<bool> TryUpdatePlaceAsync(Place p);
    public Task<LifeEvent> InsertEventAsync(LifeEvent e);      // idempotent on _id
}
```

### 4.2 `MirrorAccess` — one place for every permission question

Mirrors are **multi-user reads**, so visibility must be centralised:

```csharp
public sealed class MirrorAccess(IContactRepository contacts, DomainRules rules)
{
    Task<bool> AreFriendsAsync(string a, string b);        // accepted KanKan contact, both directions
    Task<PlaceVisibility> CanSeePlaceAsync(string viewer, Place place); // own|friend|none
    Task<bool> CanEnterAsync(string viewer, Place place);
    Task<bool> CanReadMemoryAsync(string viewer, Place place);
}
```

Rules:

| Place visibility | Owner | Friend | Stranger |
|---|---|---|---|
| private | full | none (unless the friend is a participant of an event/message there) | none |
| friends | full | view + enter + interactions + memory | none |
| public | full | full | marker + name only; entering requires a friend |

Friendship uses `IContactRepository.GetByUserAndContactAsync(userId, contactId)` with `Status == "accepted"`,
**and** respects KanKan's `DomainRules` isolation (same helper the contact and chat controllers already use).

### 4.3 `ActionCatalog`

Static `IReadOnlyDictionary<string, ActionDef>`:

```csharp
public sealed record ActionDef(
    string Key, string Label, IReadOnlyList<string> Categories,
    int MinPlayers, int MaxPlayers,
    bool RequiresPartner, bool RequiresNote, int DurationMinutes);
```

The client renders its buttons from `GET /api/mirror/actions`; adding an action is a server-only change.

### 4.4 Counters and reflections

`EventCount`, `VisitorCount` and `Reflection` are **derived but stored** on the place: recomputed on each
event insert (cheap `$inc` + a `MirrorReflection.Build(place, stats)` pure function). Storing keeps map load
to one query per user. The reflection generator is deterministic (no LLM in the slice).

### 4.5 `PlaceChatBridge` — talk inside the room

This is the one integration with existing KanKan code, and it is deliberately narrow:

```csharp
public sealed class PlaceChatBridge(IChatRepository chats, IMessageRepository messages, IChatUserRepository chatUsers)
{
    Task<(string chatId, string messageId)> SendInRoomAsync(string placeId, string senderId, string recipientId, string body);
    Task<IReadOnlyList<RoomLine>> ReadRoomAsync(string placeId, string viewerId, string friendId, int limit);
}
```

1. Find or create the direct `Chat` between the two users using the same path `ChatController` uses for
   direct chats (existing chat lookup, then create).
2. Persist the message with the existing `MessageRepository`.
3. Record a `PlaceMessage` with `ChatId` + `MessageId` as the bridge key.
4. Broadcast on `/hub/mirror` to the place group **and** on `/hub/chat` to the chat group, so the recipient's
   normal KanKan window also updates. (Phase A sends the chat-hub event; if that coupling is undesirable the
   `PlaceMessage` insert is still enough for the room, and KanKan's own list refreshes on next open.)

`ReadRoomAsync` returns only messages whose `PlaceMessage` rows exist for `(placeId, pair)` — i.e. only what
was said while both were in the room — while the full thread stays in KanKan chat.

### 4.6 `MirrorWs` — realtime

Same shape as HoMM's `WsHub`:

```csharp
public sealed class MirrorWs(IHubContext<MirrorHub> hub)
{
    public static string PlaceGroup(Guid placeId) => "place:" + placeId;
    public static string UserGroup(string userId) => "user:" + userId;
    public Task ToPlaceAsync(Guid placeId, string type, object payload);   // presence, roomMessage, action, visit
    public Task ToUserAsync(string userId, string type, object payload);   // friendPresence, invite
}
```

`MirrorHub` joins `place:{id}` from the query string (like `HommHub`) and `user:{userId}` from the JWT claim.

---

## 5. REST API (server → client contract)

All routes are `[Authorize]` and return `IResult` with `{ error }` on failure, matching the HoMM controllers.

```
GET    /api/mirror/me                       → { userId, name, mirrorId, onboarded, homePlaceId, showMeToFriends }
POST   /api/mirror/onboard                  body { name, category, look, lat, lng, address, isHome } → { placeId }
GET    /api/mirror/places?scope=mine|friends|all&category=   → PlaceSummary[]
POST   /api/mirror/places                   body PlaceDraft → { placeId }
PUT    /api/mirror/places/{id}              body PlaceEdit → 204
DELETE /api/mirror/places/{id}              → 204          (soft delete, memory retained 30 days)
GET    /api/mirror/places/search?q=         → PlaceSearchHit[]     (local catalogue)
GET    /api/mirror/places/{id}              → PlaceDetail { place, owner, whoWasHere, memory[] }
GET    /api/mirror/places/{id}/panorama     → { category, url | null, generated: bool }

GET    /api/mirror/actions                  → ActionDef[]
POST   /api/mirror/places/{id}/checkin      → { presencePlaceId, since }        (also records a Visit)
POST   /api/mirror/places/{id}/leave        → 204
POST   /api/mirror/places/{id}/actions      body { actionKey, note?, participantUserIds? } → { eventId, reflection }
GET    /api/mirror/timeline?action=&placeId=&friendId=&month=&cursor= → LifeEventDto[]

GET    /api/mirror/friends                  → FriendSummary[] { userId, name, avatarUrl, atPlaceId, atPlaceName, since, online }
GET    /api/mirror/friends/{userId}/map     → { places: PlaceSummary[] }
GET    /api/mirror/places/{id}/chat?with={userId}&limit=   → RoomLine[]
POST   /api/mirror/places/{id}/chat         body { withUserId, body } → { messageId, chatId }
GET    /api/mirror/settings                 → mirror settings
PUT    /api/mirror/settings                 body { showMeToFriends } → 204
```

### 5.1 Validation rules (server-side, authoritative)

- `lat ∈ [-90, 90]`, `lng ∈ [-180, 180]`, max 6 decimals; rounded on write.
- `name` 1–40 chars; `address` ≤ 200; `note` ≤ 500.
- `category` ∈ known set; `look` must be valid for that category (else default look).
- At most one `IsHomeBuilding` per owner (transaction-free: unset the others first).
- One active presence per user; check-in replaces it.
- Actions: `MinPlayers ≤ participants+1 ≤ MaxPlayers`; `RequiresPartner` requires an accepted friend among
  participants who is currently present; `RequiresNote` requires a non-empty note.
- **Rate limit** (in-memory `MirrorRateLimiter`, same idea as HoMM's `RateLimiter`): actions ≤ 30/hour/user,
  chat ≤ 60/min/user, place create ≤ 20/day/user.
- Cross-user access always goes through `MirrorAccess`.

---

## 6. Client architecture

### 6.1 Folder layout (mirrors `Games/Homm`)

```
client/src/components/Games/Mirror/
├── MirrorApp.tsx          mount, <Routes>, socket lifecycle
├── mirror.css             scoped under .mirror-root
├── paths.ts               MIRROR_BASE = '/games/mirror'
├── api.ts                 typed client (same send()/401-retry shape as HoMM)
├── ws.ts                  MirrorSocket (/hub/mirror)
├── types.ts               mirrors server JSON
├── text.ts                mol.* i18n helpers, errText
├── useMirrorNavigate.ts   replace-only navigation inside the app
├── ui/                    Panel, Btn, Sheet, Toast, Loading (adapted from HoMM Layout)
├── views/
│   ├── MapView.tsx
│   ├── Onboarding.tsx
│   ├── PlaceRoom.tsx
│   ├── FriendsPanel.tsx
│   └── Timeline.tsx
└── room/
    ├── Room360.tsx        R3F canvas + panorama sphere + props
    ├── panoramas.ts       category → painted panorama (static asset or CSS gradient fallback)
    └── props/             small prop meshes per category
```

### 6.2 Map rendering without a tile provider

The map is drawn as **SVG/canvas primitives in a Web Mercator projection**, not tiles:

- `latLngToWorld(lat, lng, zoom)` → pixel, standard Mercator.
- Base layer: a procedurally drawn stylised base (water where a bounding-box lookup says so, park polygons,
  road ribbons along a small curated road list, block fill). Phase A ships a per-category block fill around
  places plus a subtle grid; richer basemaps can be swapped in behind the same projection.
- Place layer: sprite per place scaled by zoom (`office → tower`, `cafe → awning shop`, …).
- Orbit layer: dashed polyline through the owner's `OrbitOrder` places.
- Friend layer: one marker per friend at `LastCheckInPlaceId`.
- Interaction: drag to pan, wheel/pinch to zoom (levels 12–19), tap to drop an onboarding pin, click a place
  to open its card.

This keeps the map dependency-free and consistent with KanKan's theme. A MapLibre/OSM adapter remains a
later swap because everything above the projection is a pure component.

### 6.3 The 360° room

- **Renderer:** `@react-three/fiber` + `@react-three/drei` (already used by `ChatRoom3D.tsx`); a sphere with
  an equirectangular texture per category, plus a handful of props, a slight camera idle drift, and action
  animations driven by a small state machine (`idle | coffee | meeting | movie | …`).
- **Assets:** painted panoramas per category live in `client/public/mirror/panorama/{category}.jpg`.
  If a file is missing, `Room360` falls back to a CSS gradient sky + flat props, and the whole canvas is
  replaced by the static image in `WebGL`-less environments.
- **Overlay:** all UI is HTML in a positioned layer above the canvas — identical in canvas mode and fallback
  mode, so features cannot regress when WebGL is unavailable.
- **Performance:** panorama at 2048×1024, `renderer.dpr = min(devicePixelRatio, 1.75)`, and the canvas pauses
  rendering (`frameloop="demand"`) when the tab is hidden.

### 6.4 Networking & state

- REST through `api.ts`; no Redux slice — the app holds view-scoped state with hooks, like HoMM views.
- SignalR: `MirrorSocket.connect({ placeId?, userId })`; reconnects automatically. Events:
  `presence`, `leave`, `action`, `roomMessage`, `friendPresence`, `visit`.
- Polling fallback: `PlaceRoom` refreshes the room every 15 s if the socket is not in `Connected` state.
- Optimistic UI: check-in flips the button immediately and reconciles on response; actions are only shown
  after the server confirms (they are authoritative records).

### 6.5 Mounting into `GamesPage`

- Add a fourth tab (`games.mirror`) and a `/games/mirror/*` route in `App.tsx` (lazy, protected), exactly
  mirroring the `/games/homm/*` route.
- `GamesPage` gains `inMirror = pathname.startsWith(mirrorPath('/'))`, `tab = inHomm ? 2 : inMirror ? 3 : storedTab`,
  and migration of the stored tab value.
- i18n: all strings under `mol.*` in `LanguageContext.tsx` for both languages.

---

## 7. Concurrency and consistency

| Scenario | Handling |
|---|---|
| Two tabs check in on the same account | Mirror `Version` check; last writer wins and the other tab receives `presence` over the socket and reconciles. |
| Two friends act simultaneously in one room | Events are append-only; no conflict. Place counters use `$inc`, not read-modify-write. |
| Friend removed while viewing their mirror | Every read re-checks `MirrorAccess`; the client shows "You can no longer view this mirror." |
| Place visibility changed to private mid-session | Next request returns 403; socket group is dropped on the next visibility check. |
| Chat bridge succeeds but `PlaceMessage` insert fails | `PlaceMessage.Id` is derived deterministically from `MessageId`, and insertion retries once; the KanKan message is never lost, only the room binding. |
| Server restart | No in-memory game state to lose; presence lives in Mongo. |

---

## 8. Security & privacy

1. **No device geolocation** in the slice. All coordinates come from user-picked map points or the catalogue.
2. `MirrorAccess` is the only code allowed to decide cross-user visibility; controllers never query places
   for another user without it.
3. A place marked `private` is excluded from every friend-facing query at the database filter level, not
   filtered in the browser.
4. Room chat requires **co-presence** (or owner wall in Phase B). A message cannot be sent into a place
   unless both participants' presence matches that place.
5. KanKan JWT is required on REST and the hub; the hub validates that the caller may join `place:{id}`.
6. Personal notes inside Life Events are visible only to the actor and chosen participants, even when the
   place is public.

---

## 9. Delivery plan for this pass (vertical slice)

| # | Work | Files |
|---|---|---|
| 1 | Entities, BSON conventions, indexes | `Models/Entities/Mirror/*.cs`, `Repositories/Mirror/{MirrorBson,MirrorDb,MirrorIndexes}.cs` |
| 2 | Domain: action catalogue, looks, reflections, place catalogue search | `Domain/Mirror/*.cs` |
| 3 | Access rules + rate limiter | `Services/Mirror/{MirrorAccess,MirrorRateLimiter}.cs` |
| 4 | Orchestration: mirror lifecycle, places, presence, actions, timeline | `Services/Mirror/MirrorService.cs` |
| 5 | Chat bridge to KanKan chat | `Services/Mirror/PlaceChatBridge.cs` |
| 6 | Realtime hub + broadcaster | `Hubs/MirrorHub.cs`, `Services/Mirror/MirrorWs.cs` |
| 7 | Controllers + DI registration + `Program.cs` wiring | `Controllers/Mirror*Controller.cs`, `Services/Mirror/MirrorServiceCollectionExtensions.cs` |
| 8 | Client shell: app, routes, api, ws, types, css, i18n keys | `client/src/components/Games/Mirror/*` |
| 9 | Views: onboarding, map, friends, timeline | `views/*` |
| 10 | Room: 360 canvas, fallback, action bar, place chat | `room/*`, `views/PlaceRoom.tsx` |
| 11 | Mount tab in `GamesPage` + route in `App.tsx` | 2 existing files |
| 12 | Verify: `dotnet build`, `tsc -b`/`vite build`, smoke the flow | — |

---

## 10. Extension points (deliberately left open)

| Future need | Where it plugs in |
|---|---|
| Real geocoder / tile provider | `IPlaceSearch`, `client/.../map/baseLayer.ts` |
| LLM-written reflections | `MirrorReflection.Build` interface |
| Group rooms (3+) | `MirrorWs` groups by place already; only the action `MaxPlayers` and chat recipient set change |
| Notifications | `INotificationRepository` already exists; call it from `MirrorService` |
| Mobile fullscreen | Reuse the HoMM `useStageFit` approach in `MirrorApp` |
| Import from Photos/Moments | New `PlaceSuggester` service writing place drafts; no schema change |