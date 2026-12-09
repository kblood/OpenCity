# Hosting the latest build

The newest master build is public at `https://<public-host>/webxr/OpenCity/latest/` (unstable, rebuilt automatically).
`<public-host>/webxr/OpenCity/latest/version.json` names the deployed commit.

## Pieces

- **The hosting laptop** (a Linux machine at home) builds and serves the game. It is the only place a build happens.
- **The public web server** holds only a reverse proxy; it stores no game files. When the laptop is off, `/latest/` is offline.
- Both use SSH, with the keys and host names kept in each machine's environment, never in this repo
  (`DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_KEY` on the development PC).

## On the hosting laptop (`~/opencity-game/`)

| Part | What it does |
| --- | --- |
| `src/OpenCity` | Read-only clone of this repo. Nothing is ever pushed from it. |
| `update.sh` | Run by the user timer `opencity-game-update.timer` every 10 minutes. |
| `serve.py` + `opencity-game.service` | Static server on `127.0.0.1:8094` for `current/` (MIME types for `.glb`, `.wasm`, `.ktx2`, ...). |
| `releases/<sha>/` | The last 3 builds. `current` is a symlink to the live one, switched atomically. |
| `update.log` | One line per update, plus the build output of a failed one. |

`update.sh` fetches `origin/master` and stops when it equals the last deployed sha. Otherwise it checks the commit out
and runs the same steps as `scripts/milestone-deploy.mjs`: `npm ci`, `node tools/fetch-vendor.mjs` (restores the
vendored GameSystems, CharacterCreator and creature-kit assets at the commits in `vendor.lock.json`, so no sibling
checkouts are needed) and `npx vite build`. The vite base is `./`, so the build works under any sub-path and needs no
base-path setting. The build is copied to `releases/<sha>`, gets a `version.json` (sha, commit date and subject, build
time), and `current` is switched. A failed build is logged and the previous release stays live. A lock file stops two
updates running at once, and the script runs under `nice -n 19` and `ionice -c3`.

The game needs no `Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy` headers.

A cold first build (npm ci, vendor fetch, vite build) takes about 90 seconds and under 1 GB of RAM.

## The tunnel

A user service on the laptop keeps a reverse SSH tunnel to the public server, forwarding two loopback-only ports there
(one for the docs site, one for this build, here `5494` -> laptop `8094`). The public server's `authorized_keys` entry for
the tunnel key is restricted with `restrict,port-forwarding,permitlisten=...,command="/bin/false"`: it can open those two
ports and nothing else.

## On the public server

Apache proxies the path to the tunnel port:

```apache
<Location /webxr/OpenCity/latest/>
    ProxyPreserveHost Off
    ProxyPass        http://127.0.0.1:5494/ disablereuse=On retry=0
    ProxyPassReverse http://127.0.0.1:5494/
</Location>
RedirectMatch ^/webxr/OpenCity/latest$ /webxr/OpenCity/latest/
```

The static landing page links to it.

## Operating it

- Force an update now: run `update.sh` on the laptop (or `systemctl --user start opencity-game-update.service`).
- Pause updates: `systemctl --user stop opencity-game-update.timer`.
- Roll back: point `current` at an older `releases/<sha>` and write that sha to `deployed.sha`; stop the timer first, or
  the next run moves forward again.
- Milestone previews (`/m/<ver>/`) and the stable `/play/` build are separate: they are uploaded by
  `scripts/milestone-deploy.mjs`.
