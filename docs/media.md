# Audio and video: how the server keeps them private

The browser sends audio and video through LiveKit, not through the office server. The office server decides who may hear and see whom. It uses only its own state: positions, zones, Do Not Disturb, blocks and roles. What a browser says about itself never gives anyone access.

## Who can hear whom

There are two kinds of LiveKit room:

- **The office room.** Everyone in the open areas is in it. There, each person has an **audience list**: the people who may receive their audio and video. The list comes from the distance (join within 192 px, leave beyond 224 px for more than 2 seconds) and from the walls. A wall between two people ends the contact.
- **A zone room.** The meeting room and the private office each have their own LiveKit room. Only people who stand in the zone get a token for it.

These rules are always true:

- A pair is in both lists or in none.
- Do Not Disturb ends all contact in the open areas. In a zone room people still hear each other.
- A block ends the contact of the two people everywhere, in both directions.
- While the server does not know a person's block list, it treats everyone as blocked for that person.
- A guest gets a token only for zones that the office settings open for guests.
- The name of a LiveKit room contains the company and the office. A token of one company never opens a room of another.
- Nobody may share a screen yet. If someone does, the server takes it away and writes `media.screen_share_blocked` to the audit log.

The rules are in `packages/shared/src/media/audience.ts`. The room uses them in `apps/server/src/rooms/roomMedia.ts`.

## Messages when a person changes the room

When someone walks into the meeting room, the server sends in this order:

1. `media:audience` for the old room, with an empty list. The browser stops sending to everyone there.
2. `media:audience` for the new room, with the people inside.
3. `media:room` with the token for the new room. The browser changes its LiveKit connection.

When someone leaves a zone, the server also removes them from the LiveKit room of that zone. It removes people from LiveKit after a kick, after lost access and at the end of the session too, from the zone room and from the office room. It does not do this in the office room when a new tab replaces an old one, because both tabs have the same LiveKit identity.

Each list and each token has a number (`seq`) that only goes up. A browser ignores an older one. So a slow answer to `media:join` cannot send a person back to the old room.

## When a browser does not follow

The browser applies its own list, then answers with `media:perm_applied`. If someone left the list and no answer comes within 3 seconds, the server acts itself:

| What happened | What the server does |
| --- | --- |
| Someone left the list for a strict reason (room change, Do Not Disturb, block, left the office) | It takes the camera and the microphone away |
| Someone only walked away | It ends that one subscription. If it does not know the tracks, it takes the camera and the microphone away |
| Three missed answers within 5 minutes | It removes the person from the LiveKit room |

The next answer for the newest list gives the camera and the microphone back. The server looks for missing answers every 250 ms, so it can act up to 250 ms later.

LiveKit also reports to the server (webhooks). If a person joins a LiveKit room where the office does not put them, the server removes them and writes `media.mismatch` to the audit log.

## When LiveKit does not answer

If LiveKit is busy or cannot be reached, the server tries a call again, up to five times. Removals and lost permissions go first. If such an important call still fails, the server **fails closed** for that person: no new tokens. It logs one `ALERT` line, writes `media.api_failed` to the audit log and tries again every 30 seconds. When the call works, a person who is still in the call gets a new token at once. Everyone else presses **Try again**.

## LiveKit Cloud and your own LiveKit server

With `LIVEKIT_CLOUD=true`, a removal also makes the person's old tokens invalid. A LiveKit server of your own cannot do this. There, an old token works until it ends (60 seconds for a zone, 10 minutes for the office). If someone uses one, the webhook check removes them again. So **set up the webhook** (see `docs/deploy.md`).

## Known limits

- **Only one server process.** The office rooms live in its memory. A webhook that reaches another process looks like a mismatch, and that process would remove the person.
- **After a restart** the server does not know who is still connected to LiveKit. People get new lists and tokens when their browser joins again.
- **A changed browser** can answer "applied" without doing it. It can then only send its own audio and video to people in the same LiveKit room. It cannot hear people who do not have it on their list, because each sender decides who receives.
- In a very full open area (about 200 people close together) one calculation of the lists takes about 50 ms.
