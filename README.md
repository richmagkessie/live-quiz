# markIt

A live multiplayer quiz. The host runs it on a projector; players join on their phones with a 6-digit PIN or by scanning a QR code, answer against the clock, and climb a live leaderboard.

## Run it

```bash
npm install
cp .env.example .env     # set HOST_PASSWORD (and APP_NAME if you like)
npm start                # players: http://localhost:3000   host: http://localhost:3000/host
npm test                 # CSV, game-engine and full socket quiz tests
```

Requires Node 18+. Phones on the same Wi-Fi can join via your computer's local IP (e.g. `http://192.168.1.20:3000`).

## Running a quiz

1. Open `/host`, enter the host password and a title, upload the questions CSV.
2. Players open the site (or scan the QR) and enter the PIN and their index number.
3. Press **Start quiz**. Each question closes when time runs out or everyone has answered.
4. Reveal → leaderboard → next question, automatically (6 s / 10 s) or by pressing Next.
5. Final podium; **Download results** (a locked Excel file) for the full per-question breakdown.

Host keys: **Space** or **→** next step · **P** pause auto-advance · **F** fullscreen. Click a player's name in the lobby to remove them.

## Questions file

Start from `public/question-template.xlsx` (**Get the template** on the host screen): dropdowns, a check on every row, and only the input cells can be edited. Upload the `.xlsx` as it is. CSV files (`public/question-template.csv`) still work; save them as **CSV UTF-8**.

| column | notes |
|---|---|
| `type` | `quiz` (scored) or `poll` (opinion, no score). Blank = quiz |
| `question` | up to 300 characters |
| `option_a` … `option_d` | A and B required; C and D optional, filled in order |
| `correct` | quiz only: `A` to `D` |
| `time_limit` | seconds, 5 to 240 (default 20) |
| `explanation` | optional, shown with the answer |

Errors are reported with the spreadsheet row number. Semicolon-separated files (some European Excel versions) work too.

## Scoring

- Correct answers score 500 to 1000 points, more for answering faster.
- Answer streaks add +50 per consecutive correct answer after the first (up to +250).
- Polls never score. The host can **void** a question after it closes, removing its points for everyone.
- Equal scores share a rank.

## How it works

- `src/server.js`: Express + Socket.IO; host and player events, QR codes, results download, rate limits.
- `src/game.js`: one quiz's state machine, scoring and the separate host/player views (players never receive the correct answer while a question is open).
- `src/csv.js`: question file parser and validation.
- `public/`: host screen (`host.html`, `js/host.js`) and player phone view (`index.html`, `js/player.js`).

Quizzes are kept in memory, so restarting the server ends any running quiz. Phones and the host screen reconnect automatically after a dropped connection.

## Deploy

Render: push this folder to a Git repository, then **New → Blueprint** and pick the repo (`render.yaml` is included). Set `HOST_PASSWORD` in the dashboard. Set `PUBLIC_URL` if you use a custom domain. On Render's free plan the server sleeps when idle, so open the site a minute before a session to wake it.
