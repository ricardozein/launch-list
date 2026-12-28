# launch-list

A small service for "tell me when it is ready" forms. A static site posts an email address to it, and it keeps the address in one SQLite file until you send your launch email and delete the list.

It needs Node 26 and nothing else. No package is installed.

## What it does

- **Takes a plain HTML form.** The form works without JavaScript. A site that wants to stay on the page can send the same form with `fetch`.
- **Stores little.** The address, the list, the time, and which notice the visitor read. It does not store the internet address (IP) or anything about the browser, and it does not write them to its log.
- **Shows nothing.** No web address lists or counts the addresses. You read a list with a command on the server.
- **Tells a sender nothing.** A repeated address gets the same answer as a new one. So does a filled trap field.
- **Limits abuse.** It takes posts only from the sites you name, and it limits the tries per internet address and per list. The counters live in memory for one hour.
- **Deletes for real.** A deleted address is overwritten in the database file, and the daily copies are replaced.

It sends no email and has no confirmation step. If you need those, use a mailing list manager such as [listmonk](https://listmonk.app).

## Run it

```bash
cp lists.example.json lists.json   # then edit it
docker build -t launch-list .
docker run -d --name launch-list \
  -v "$PWD/lists.json:/app/lists.json:ro" \
  -v launch-list-data:/data \
  -p 127.0.0.1:8080:8080 \
  launch-list
curl http://127.0.0.1:8080/healthz
```

The last command prints `ok`. Without Docker, `node src/server.mjs` does the same and keeps the database in `./data`. `examples/compose.yaml` runs the container with a read-only file system and no extra privileges.

The service speaks plain HTTP, so put a proxy with HTTPS in front of it. The proxy must write the visitor's address into `X-Real-Ip` or `X-Forwarded-For` and drop what a client sent in those headers. Traefik, Caddy and nginx can do this. If visitors reach the service with no proxy, set `TRUST_PROXY=0`.

## Configuration

A list is one form. `lists.example.json` shows the shape:

```json
{
  "my-product": {
    "product": "My Product",
    "origins": ["https://example.com", "https://www.example.com"],
    "home": "https://example.com/",
    "thanks": "https://example.com/thanks",
    "notices": {
      "one-email-2026": "One email when it is ready, and nothing else."
    }
  }
}
```

| Key | What it is |
| --- | --- |
| the name (`my-product`) | Part of the address the form posts to. Letters a-z, digits and `-`. |
| `product` | The name people know. It appears on the page shown after a mistake. |
| `origins` | The sites that may post to this list. A site belongs to one list. |
| `home` | Where the link on a message page leads. |
| `thanks` | Where a plain form post is sent after it is stored. |
| `notices` | The promise shown next to the form, by id. Each stored address keeps the id it came with. When you change the text, add a new id and keep the old one. |

The service refuses to start on a mistake and says which one.

| Variable | Default | What it does |
| --- | --- | --- |
| `LISTS_JSON` | | The lists as one JSON text. It wins over the file. |
| `LISTS_FILE` | `lists.json` | The file with the lists. |
| `DATA_DIR` | `data` (`/data` in the image) | Where the database and its daily copies live. |
| `PORT` | `8080` | |
| `LIMIT_PER_ADDRESS` | `10` | Tries from one internet address in an hour. An IPv6 address counts as its /64 block. |
| `LIMIT_PER_LIST` | `1000` | Tries for one list in an hour, from everywhere. |
| `SNAPSHOTS_KEPT` | `7` | Daily copies of the database to keep. |
| `TRUST_PROXY` | `1` | `0` ignores `X-Real-Ip` and `X-Forwarded-For`. |

## The form

```html
<form method="POST" action="https://forms.example.com/v1/lists/my-product">
  <p hidden>
    <label for="bot-field">Leave this field empty</label>
    <input id="bot-field" name="bot-field" type="text" tabindex="-1" autocomplete="off">
  </p>
  <input type="hidden" name="notice" value="one-email-2026">
  <label for="email">Email address</label>
  <input id="email" name="email" type="email" autocomplete="email" required>
  <button type="submit">Tell me when it is ready</button>
  <p>One email when it is ready, and nothing else.</p>
</form>
```

- `email` is the only field you need.
- `bot-field` is a trap. People do not see it, so a post that fills it is thrown away.
- `notice` is optional. An id the list does not know is stored as empty.

If your site sends a Content-Security-Policy, add the service to `form-action`, and to `connect-src` when you use `fetch`.

To stay on the page, send the same fields with `fetch` and ask for JSON:

```js
const response = await fetch(form.action, {
  method: 'POST',
  headers: { Accept: 'application/json' },
  body: new URLSearchParams(new FormData(form))
})
const { ok, error } = await response.json()
```

A request like this needs no preflight. The browser reads the answer only on the sites named in `origins`.

## Answers

`POST /v1/lists/<name>` takes `application/x-www-form-urlencoded`, up to 4096 bytes.

| Case | Plain form post | With `Accept: application/json` |
| --- | --- | --- |
| Stored, repeated, or trap filled | `303` to `thanks` | `200` `{"ok":true}` |
| Not an email address | `400` and a short page | `400` `{"ok":false,"error":"invalid_email"}` |
| Over a limit | `429` and a short page | `429` `{"ok":false,"error":"rate_limited"}` |
| Posted from another site | `403` and a short page | `403` `{"ok":false,"error":"origin"}` |
| Could not be saved | `500` and a short page | `500` `{"ok":false,"error":"failed"}` |

The other answers are `404` for an unknown list or address, `405` for another method, `413` for a body that is too long and `415` for a body that is not a form. `GET /healthz` answers `ok`.

A page never repeats what was sent. Every answer forbids caching, framing and indexing.

## Your lists

Run these where the service runs, for example with `docker exec launch-list node src/cli.mjs counts`.

| Command | What it does |
| --- | --- |
| `counts` | How many addresses each list holds. |
| `export <list>` | The list as CSV: `email,created_at,notice`. |
| `remove <list> <email>` | Deletes one address, for a person who asks. |
| `clear <list> --yes` | Deletes a whole list. |
| `snapshot` | Writes today's copy of the database now. |
| `copy <file>` | Writes a complete copy to a new file. It is safe while the service runs. |

`remove` and `clear` overwrite the rows in the database file and replace the daily copies, so the address is in no file of the data folder afterwards. A copy you took to another machine is yours to delete.

## Data

- `launch-list.db` in `DATA_DIR` is the database. Next to it, `snapshots/` holds one copy per day.
- The copies guard against a mistake or a damaged file. They do not guard against a lost disk. For that, write a fresh copy with `copy <file>` and take it to another machine from time to time.
- The log is one line of JSON per request, with the time, the list and the outcome. It holds no email address and no internet address.

## Development

```bash
npm test
```

The tests use Node's own test runner and start the service on a free port with a database in memory.

## Licence

[MIT](LICENSE)
