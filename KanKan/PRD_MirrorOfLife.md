# PRD — Mirror of Life (镜中人生)

**Version:** 1.0
**Date:** 2026-11-03
**Status:** Draft for implementation (vertical slice)
**Project:** KanKan (`client/` + `server/`)
**Stack:** .NET 10 + MongoDB + SignalR, React 18 + TypeScript + Vite

---

## 1. Executive Summary

### 1.1 Product statement

**Mirror of Life** is a map-based social game embedded in KanKan. It gives the player a *mirror world*
built from their own real world: the buildings they work in, the cafés they drink in, the streets
they walk. But the game is not a fitness tracker — **real-world locations anchor the world, and every
activity is played by hand.** Where you already are in life, you also are in the game; what you do there
in the game is a deliberate act of play.

The social layer is the core loop. Friends are the same KanKan friends. You can see where a friend is
*on the in-game map as their chosen game location*, hang out there together, and talk in KanKan chat
without leaving the place — the conversation is bound to the room, so later it becomes part of that
place's memory.

### 1.2 The one-sentence pitch

> "Your real neighbourhood, mirrored as a place you play in with your friends."

### 1.3 What it is not

| Not this | Because |
|---|---|
| An activity tracker that auto-syncs your calendar/phone | Locations are real, but activities are voluntary and manual — the activity *is* the gameplay. |
| A fitness/quantified-self dashboard | No metrics, no streaks-as-obligation. The reward is social presence and place memory. |
| A map of your actual GPS trail | The map shows places you choose to anchor and where you *choose* to appear. Your real-time position is never tracked. |
| A second chat app | Chat is KanKan's. Mirror of Life opens the place you are both in; the messages live in the normal KanKan conversation. |

---

## 2. User Context (decided scope)

These four decisions came out of the first product review and frame the whole document:

| # | Decision | Consequence |
|---|---|---|
| 1 | **Places come from the map.** The player anchors a place by picking a real point on the map (search / tap). | Places carry real latitude/longitude and a map-derived address. The server never imports third-party inventories. |
| 2 | **Activities are manual.** The player performs the action in-game (check-in at a place, then an action such as *coffee*, *meeting*, *movie*, *date*). | Actions are an authored catalog, each with its own small "play" (a token action, a note, an optional group). No passive sync. |
| 3 | **Core loop is social-first.** | Presence, joint actions, and place-bound chat between KanKan friends outrank personal progression. Delivery order (map → place → *friends' mirrors* → place chat) follows this. |
| 4 | Implementation this pass is a **vertical slice**. | One complete end-to-end path from anchoring a place to chatting inside it with a friend. |

---

## 3. Personas & Key Scenarios

### 3.1 Persona: the anchored urbanite

A thirty-something professional working in a large office tower in Beijing. Their day is a sequence of
places: home, subway station, office, the coffee shop on the 2nd floor, the gym two blocks away. Their
friends are scattered across the same city and their KanKan contacts.

**What they want from a game:** a light, pleasant way to *be somewhere with someone* between real meetups.

### 3.2 Scenarios

**S1 — Anchor my building (onboarding).**
The player opens Mirror of Life for the first time. They search "Galaxy SOHO, Beijing", tap the marker,
name the place "My Office", pick a building look (office tower), and set it as their **Home Building**.
Their mirror world is born with one building and they stand in it.

**S2 — Set up my daily orbit.**
They add three more places: the coffee shop, the gym, the bar street. Each one is pinned on the map with a
look that matches (café, gym, street). A dashed line links places they visit in sequence — their *orbit*.

**S3 — Play a coffee.**
From the map they enter the coffee shop — a 360° painted interior. They press **Check in**, then choose the
action **Coffee**. The action plays (a cup is filled, a small animation, a short note box). A Life Event is
recorded: *"Coffee at Lan Café · 08:40"*.

**S4 — Visit a friend's mirror.**
On the friends panel, a friend appears **"At My Office"**. The player opens that place in the friend's mirror
and sees it is a different building look (their friend chose a glass tower). They press **Visit**.

**S5 — Talk by the window.**
Now both of them are in the same room. The player types a message in the place chat. The message is posted to
the normal KanKan conversation between the two of them, and also appended to the place's memory timeline.
Six months later, opening *My Office* shows "Conversations here: 14, with Wei, 2026-11-03".

**S6 — Who was here.**
Opening any place shows *"Who was here"*: friends who have checked in here, each with the last action and date.

---

## 4. Core Loop

```
            ┌───────────────────────────────────────────────────────┐
            │                                                       │
   anchor a place  ──▶  check in  ──▶  play an action  ──▶  meet a friend
   (map is real)        (you are      (coffee, meeting,      (see them on the map,
                        visibly here)  movie, date)           visit their place)
                                                                   │
                                                                   ▼
                                                        talk in KanKan from the room
                                                       (messages join place memory)
            ▲                                                       │
            └───────────────────────────────────────────────────────┘
                    place memory grows; next session it feels inhabited
```

**Loop economy:** there is no currency. The two "resources" are **presence** (who can see you are here) and
**place memory** (durable record of what happened here with whom). Both are social.

---

## 5. Feature Specification

Priority: **P0** = vertical slice (this pass) · **P1** = next · **P2** = later.

### 5.1 Onboarding — "Your first place" (P0)

**Goal:** in under two minutes, the player has a placed, named building and stands inside it.

| Step | UI | Rules |
|---|---|---|
| 1 | Full-bleed map, search box at top | Search is against the place catalogue (see 5.2). Tapping the map drops a pin at that point. |
| 2 | Place details sheet | Fields: Name (required, ≤ 40 chars), Category (Office / Home / Café / Restaurant / Gym / Park / Street / Shop / Other), Look (building style), Address (auto-filled from map point, editable) |
| 3 | "This is my Home Building" checkbox | At most one Home Building per mirror; setting it again moves it. |
| 4 | Confirm | Creates the place, centers the map on it, enters its interior. |

Onboarding is the only blocking flow. Everything after it is free-form.

### 5.2 The Map (P0)

- **Visual language:** a stylised street map — muted parchment/ink palette rather than a photographic tile
  map, so it reads as a *game map* that happens to be geo-true. Water, parks, street lines and blocks are
  derived from the geo coordinates and cached server-side as a rendered map image per zoom level.
- **Places** are rendered as building sprites scaled by zoom. Hover/tap shows a name plate with category icon.
- **Your orbit:** a dashed line connects your *pinned* places in the order you use them most, drawn under
  buildings; it is pure atmosphere, never a route suggestion.
- **Friend markers:** for each friend, one marker at the place they most recently checked in, labelled
  *"Wei · at Lan Café"*. A friend who has never checked in shows no marker (opt-in presence only).
- **Legend / filter:** All places · Mine · Friends'. Toggling is per-session.
- **Empty state:** first-time map shows only the onboarding pin.

**Privacy:** a place is *public* (visible on friends' maps), *friends-only* (default for new places), or *private*
(hidden from map; its interior can still be opened by the owner and by friends you explicitly invite). Only
friends-only and public places produce friend markers. A separate master switch **"Show me to friends"**
(default on) removes your marker entirely when off.

### 5.3 Place Interior — the 360° room (P0)

Entering a place shows a **360° painted interior** matching the category:

| Category | Interior |
|---|---|
| Office | Open-plan floor, tall windows over a skyline, desks, a meeting room |
| Café | Counter, window bar stools, plants |
| Home | Living room, window, lamp |
| Restaurant / Bar | Tables, hanging lights |
| Gym | Equipment rows, mirrored wall |
| Park / Street | Outdoors: trees/street, benches |
| Shop | Shelves |
| Other | Generic room |

- Renderer: a single WebGL scene (React Three Fiber already in the client stack) with a skybox-style
  equirectangular painted panorama per category, plus a few foreground props. **No walk-around, no physics,
  no character animation** — the player is a viewpoint, and the room is a stage for actions.
- Overlay chrome (HTML on top of the canvas):
  - Top bar: place name, category, back to map.
  - Left panel: **Who is here now** (friend avatars), **Who was here** (history), **Place memory** (recent events).
  - Bottom bar: **Check in** / **Leave**, **Play an action**, **Talk**.
- Interacting with an action such as *Coffee* plays a short authored animation (camera nudge, prop change,
  toast with the line) and then asks for an optional note.

**Fallback:** devices without WebGL show a static painted image of the same interior with the identical
overlay chrome. All game functions must work in fallback.

### 5.4 Presence & Check-in (P0)

- One **active place** per player at a time. Checking in elsewhere silently leaves the previous place.
- Presence is **not** a location service. The server stores only *which place id* you are at, updated when
  you take a game action; it never derives position from the device.
- Auto-leave after **120 minutes** of inactivity (any action, chat, or heartbeat from the interior restarts it).
- The map's friend marker uses the *last manual check-in*, not live presence, plus a small "now" dot if the
  friend's presence is still fresh.

### 5.5 Actions — the "play" (P0)

An action is a small authored interaction, not a form. Catalogue (server-side definitions, client-rendered):

| Key | Label | Category | Play | Plays well with |
|---|---|---|---|---|
| `coffee` | Coffee | Café/Office/Home | Pour animation, note box | 1–2 players |
| `meeting` | Meeting | Office | Round table with participants' avatars | 2+ |
| `lunch` | Lunch | Restaurant/Office | Table set, plate animation | 1+ |
| `movie` | Movie | Any | Screen dims, 3-line review box | 1+ |
| `date` | Date | Any | Two seats, candle; a partner must accept (unless solo) | 2 |
| `workout` | Workout | Gym/Park | Equipment animation, duration chip | 1+ |
| `walk` | Walk | Park/Street | Ambient walk, no form | 1+ |
| `shopping` | Shopping | Shop | Shelf animation, list of items | 1+ |
| `rest` | Rest | Home | Lamp toggles, no form | 1 |
| `custom` | Something else | Any | Free-text label + note | 1+ |

- Each action produces a **Life Event**: `{ placeId, actionKey, note?, startsAt, participantUserIds[] }`.
- Actions are **manual**: creation only happens when a player presses the action button. Nothing is inferred.
- **Group actions:** if friends are present in the same place, the acting player may tick them; the event
  records all participants and each friend receives an in-game notification ("Wei logged *Coffee* with you at
  Lan Café"). Participants can decline and the event becomes personal to the actor.

### 5.6 Place Memory & Timeline (P0)

- **Place memory** = the chronologically merged list of *Life Events* and *place-bound chat messages* at a place,
  grouped by day. Visible to its owner and to friends (per place visibility).
- **Timeline view** (in the game, not a new KanKan page) lists the player's Life Events newest-first with
  filters: place, action, friend involved, month.
- **Reflection line:** at the top of each place, one generated sentence from the event count and recency, e.g.
  *"A place you come back to — 18 coffees since June, often with Wei."* Deterministic machine generation from
  counters (no LLM call needed for the slice).

### 5.7 Social — Friends & Talking Inside a Room (P0)

- **Friends list** is drawn from KanKan contacts (accepted only). No separate friend system, no invitations
  inside the game beyond a link to KanKan contacts.
- **Friend mirror view:** opens the friend's map filtered to places that friend shared with you.
- **Visit:** if the friend has checked in at a place, the visitor can enter the room directly.
- **Place chat (P0):**
  - Choosing **Talk** opens a compact chat panel bound to `(placeId, friendUserId)`.
  - "Talk here" is available only when both players are in the same place (or the owner, for a place's own
    asynchronous wall).
  - Messages are posted to the existing KanKan direct conversation (created on demand), and the place chat panel
    lists exactly the messages **sent while both were in this place** — so the room only remembers the
    conversation that happened in it.
  - Messages also appear on the place's memory timeline as `chat` entries.
  - If a friend is not in the room, the panel offers **"Ping"** — a KanKan message with a place card link saying
    "I'm at Lan Café — come by?" instead of allowing an in-room message.
- **Ambient presence:** friend avatars in the room, with the action they last played here.

### 5.8 Notifications (P1 — design now, deliver later)

- "Wei is at Lan Café, 2 min from your office" style notice at most once per friend per day.
- "Wei logged *Coffee* with you".
- Delivered through KanKan's notification store; toggles per type in the game settings panel.

### 5.9 Mobile (P0 constraints inherited from KanKan)

Mirror of Life is a KanKan Games tab entry, so it must work on phone and desktop and offer fullscreen on mobile,
per KanKan's existing games requirement. The interior canvas must respect `100dvh` and safe areas.

### 5.10 Explicitly out of scope for the slice

Voice/video in rooms, decorating interiors, economy/currencies, AI companions, real-time GPS, calendar import,
multi-city travel mode, achievements, web-only tile providers.

---

## 6. Data Requirements (product view)

| Entity | Owner | Purpose | Visibility |
|---|---|---|---|
| Mirror | Player | One per KanKan user. Home building link, map centre, settings. | Self |
| Place | Player | A real anchor point (lat/lng) + look + name + visibility. | Per-place visibility |
| Check-in / Presence | Player | Current place, last manual check-in. | Friends (when visible) |
| Action Definition | System | Catalogue of plays. | Everyone |
| Life Event | Player | One played action with participants and note. | Owner + participants + place visibility |
| Place Message | Place | Chat message recorded while in the place. | Participants / place visibility |
| Visit | Place | A friend's entry into a place (for "who was here"). | Per-place visibility |

---

## 7. Non-functional Requirements

| Area | Requirement |
|---|---|
| Latency | Map load < 1.5 s on broadband; interior < 1.0 s after category paint is cached. |
| Realtime | Presence and room chat delivered < 500 ms on the same region. |
| Availability | Degraded mode: if realtime is unavailable, the interior still loads, check-in and actions still work (polling every 15 s). |
| Accessibility | All actions operate from keyboard; 360 canvas has a static-image fallback; contrast targets match KanKan's theme foundation. |
| Privacy | No device geolocation is requested by the slice. Friends-only visibility by default. A master "Show me to friends" switch. Leaves are immediate and remove presence. |
| i18n | All UI strings in KanKan's English/Chinese dictionaries (`mol.*` keys). |
| Compliance | Places are user-created anchors, not third-party map data. Coordinates are stored with ≤ 6 decimals. |

---

## 8. Success Criteria (slice)

1. A new user can anchor a first place and stand inside it in **< 2 minutes** without help.
2. Two KanKan friends, each with one place, can see each other's marker, visit the same room, and exchange a
   message that appears in both the room and their KanKan conversation.
3. Every action recorded on the map is traceable to a **manual** player press.
4. The interior works with WebGL disabled (static fallback).

---

## 9. Delivery Plan

| Phase | Deliverable |
|---|---|
| **A (this pass)** | Vertical slice: onboarding, map, place interior with 360 canvas + fallback, check-in, actions, friends' mirrors, place chat bridged to KanKan, place memory timeline. |
| **B** | Notifications, orbit/pinning polish, place wall (async), richer 360 panoramas, map derivative caching. |
| **C** | Group rooms (3+ friends), joint action acceptance flow hardening, mobile fullscreen parity, settings. |

---

## 10. Open Questions

1. Should a friend who is **not** in KanKan contacts but is in the same place domain be discoverable? (Current: no.)
2. Should a place's memory be exportable to a KanKan Moment? (Deferred to B.)
3. How long should a place's memory be retained after the place is deleted? (Proposal: soft-delete, 30 days.)