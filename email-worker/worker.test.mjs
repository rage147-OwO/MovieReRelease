import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import worker from "./worker.mjs";

test("reads the Gmail acknowledgement without forwarding the mail credential", async (context) => {
  const origin = "https://movies.example.com";
  const relay = "https://script.google.com/macros/s/test/exec";
  const acknowledgement = "https://script.googleusercontent.com/macros/echo?test=1";
  const secret = "a".repeat(64);
  const token = "b".repeat(64);
  let storedDelivery = false;
  const fetchMock = context.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.redirect, "manual");
    if (url === relay) {
      const message = JSON.parse(options.body);
      assert.equal(message.key, secret);
      assert.equal(message.htmlBody, undefined);
      return new Response(null, { status: 302, headers: { Location: acknowledgement } });
    }
    assert.equal(String(url), acknowledgement);
    assert.equal(options.body, undefined);
    return Response.json({ ok: true });
  });
  const env = {
    SITE_URL: origin + "/",
    GMAIL_RELAY_URL: relay,
    GMAIL_RELAY_SECRET: secret,
    EMAIL_REQUEST_LIMIT: { async limit() { return { success: true }; } },
    DB: {
      prepare(statement) {
        return {
          bind(...values) {
            return {
              async first() { return { token }; },
              async run() {
                assert.match(statement, /^UPDATE pending_subscriptions SET mail_sent = 1/);
                assert.deepEqual(values, [token]);
                storedDelivery = true;
              },
            };
          },
        };
      },
    },
  };

  const response = await worker.fetch(new Request("https://mail.example.com/request", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "subscribe", email: "reader@example.com" }),
  }), env);

  assert.equal(response.status, 204);
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.equal(storedDelivery, true);
});

test("sends the weekly digest with current and upcoming posters through the Gmail relay", async (context) => {
  const origin = "https://movies.example.com";
  const relay = "https://script.google.com/macros/s/test/exec";
  const secret = "a".repeat(64);
  const secretHash = createHash("sha256").update(secret).digest("hex");
  const token = "b".repeat(64);
  const email = "reader@example.com";
  const movies = {
    now_playing: [{
      is_rerelease: true,
      title: '영화 & "<포스터>"',
      release_date: "2026-12-02",
      poster: "https://images.example.com/current.jpg?w=96&h=144",
      naver_link: "https://movies.example.com/showtimes?id=1",
      theaters: ["1"],
      theater_times: { "1": { "2026-12-02": ["19:00"] } },
    }, {
      is_rerelease: true,
      title: "이미지 없는 영화",
      release_date: "2026-12-02",
      poster: "javascript:alert(1)",
      naver_link: "javascript:alert(2)",
    }],
    upcoming: [{
      is_rerelease: true,
      title: "다음 주 영화",
      release_date: "2026-12-09",
      poster: "https://images.example.com/upcoming.jpg",
    }],
  };
  const properties = new Map();
  const sent = [];
  const script = readFileSync(new URL("./gmail-relay/Code.gs", import.meta.url), "utf8");
  const appsScript = runInNewContext(
    script.replace("REPLACE_WITH_RELAY_KEY_SHA256", secretHash) + "\ndoPost",
    {
      ContentService: {
        MimeType: { JSON: "json" },
        createTextOutput: text => ({ setMimeType: () => text }),
      },
      Utilities: {
        DigestAlgorithm: { SHA_256: "sha256" },
        Charset: { UTF_8: "utf8" },
        computeDigest: (algorithm, value, charset) => [...createHash(algorithm).update(value, charset).digest()],
      },
      LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
      PropertiesService: {
        getScriptProperties: () => ({
          getProperty: key => properties.get(key) ?? null,
          setProperty: (key, value) => properties.set(key, String(value)),
          getProperties: () => Object.fromEntries(properties),
          deleteProperty: key => properties.delete(key),
        }),
      },
      MailApp: { getRemainingDailyQuota: () => 1, sendEmail: message => sent.push(message) },
    },
  );
  const fetchMock = context.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url) === origin + "/data/movies.json") return Response.json(movies);
    if (String(url) === origin + "/data/theaters.json") {
      return Response.json({ theaters: [{ id: 1, name: "극장 & 홀" }] });
    }
    assert.equal(url, relay);
    return Response.json(JSON.parse(appsScript({ postData: { contents: options.body } })));
  });
  let delivered = false;
  const env = {
    SITE_URL: origin + "/",
    GMAIL_RELAY_URL: relay,
    GMAIL_RELAY_SECRET: secret,
    DB: {
      prepare(statement) {
        return {
          async first() { return { 1: 1 }; },
          bind(...values) {
            return {
              async run() {
                if (statement.startsWith("UPDATE subscribers SET last_digest_week")) {
                  assert.deepEqual(values, ["2026-11-30", token, "2026-11-30"]);
                  delivered = true;
                }
              },
              async all() {
                return { results: values[0] ? [] : [{ email, unsubscribe_token: token }] };
              },
            };
          },
        };
      },
    },
  };

  await worker.scheduled({ scheduledTime: Date.parse("2026-11-30T00:00:00Z") }, env);

  assert.equal(fetchMock.mock.callCount(), 3);
  assert.equal(delivered, true);
  assert.equal(sent.length, 1);
  const [message] = sent;
  assert.equal(message.to, email);
  assert.equal(message.subject, "[재개봉 알리미] 2026-11-30 ~ 2026-12-06");
  assert.match(message.body, /12-02 극장 & 홀 19:00/);
  assert.match(message.body, /다음 주 영화/);
  assert.match(message.htmlBody, /src="https:\/\/images.example.com\/current.jpg\?w=96&amp;h=144"/);
  assert.match(message.htmlBody, /alt="영화 &amp; &quot;&lt;포스터&gt;&quot; 포스터"/);
  assert.match(message.htmlBody, /12-02 극장 &amp; 홀 19:00/);
  assert.match(message.htmlBody, /이미지 없는 영화/);
  assert.match(message.htmlBody, /src="https:\/\/images.example.com\/upcoming.jpg"/);
  assert.doesNotMatch(message.htmlBody, /javascript:/);
  const unsubscribeUrl = origin + "/#weekly-email=unsubscribe." + token;
  assert.ok(message.body.includes(unsubscribeUrl));
  assert.ok(message.htmlBody.includes('href="' + unsubscribeUrl + '"'));
});
