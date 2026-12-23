package app.margent.android.protocol

import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Request
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Exercises [PairingCode], [PinnedConnection], and [HostClient] against the real workspace Node.js
 * Margent service (`packages/service/dist/service.mjs`) over local TLS.
 */
class MobileProtocolIntegrationTest {
  private val json = Json { ignoreUnknownKeys = true }

  private fun repoRoot(): File {
    var dir: File? = File(System.getProperty("user.dir") ?: ".").canonicalFile
    while (dir != null) {
      if (File(dir, "packages/service/dist/service.mjs").exists()) return dir
      dir = dir.parentFile
    }
    error("Could not locate Margent repository root with built packages/service/dist/service.mjs")
  }

  private class ServiceHarness(repoRoot: File) : AutoCloseable {
    private val scriptFile: File
    private val process: Process
    private val reader: BufferedReader
    private val writer: OutputStreamWriter
    private val json = Json { ignoreUnknownKeys = true }

    init {
      val script =
        """
        import { generateKeyPairSync, createHash, randomBytes } from "node:crypto";
        import { execFileSync, spawn } from "node:child_process";
        import { createServer as createHttpsServer } from "node:https";
        import { createServer as createEdge } from "node:tls";
        import { connect } from "node:net";
        import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
        import { networkInterfaces, tmpdir } from "node:os";
        import { join } from "node:path";
        import { createInterface } from "node:readline";
        import { createRequire } from "node:module";

        const dir = mkdtempSync(join(tmpdir(), "margent-android-test-"));
        const secret = randomBytes(32).toString("hex");
        const detectedV6 = Object.values(networkInterfaces())
          .flat()
          .filter((e) => e && !e.internal && e.family === "IPv6" && /^(?:[23][0-9a-f]{3}|f[cd][0-9a-f]{2}):/iu.test(e.address))
          .map((e) => e.address);

        function makeIdentity(existingKeyPem, edge = false) {
          const keyPath = join(dir, "key-" + randomBytes(4).toString("hex") + ".pem");
          const certPath = join(dir, "cert-" + randomBytes(4).toString("hex") + ".pem");
          let keyPem = existingKeyPem;
          if (!keyPem) {
            const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
            keyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
          }
          writeFileSync(keyPath, keyPem);
          execFileSync("openssl", [
            "req", "-new", "-x509", "-key", keyPath, "-out", certPath,
            "-days", "1", "-subj", "/CN=Margent Test",
            ...(edge ? ["-addext", "subjectAltName=IP:127.0.0.1"] : [])
          ], { stdio: "ignore" });
          const certPem = readFileSync(certPath, "utf8");
          const pubDer = execFileSync("openssl", ["ec", "-in", keyPath, "-pubout", "-outform", "DER"], { stdio: ["ignore", "pipe", "ignore"] });
          const point = pubDer.subarray(pubDer.length - 65);
          const pin = createHash("sha256").update(point).digest("hex");
          return { key: keyPem, cert: certPem, pin };
        }

        const primaryId = makeIdentity();
        let service = null;
        let loopbackPort = 0;
        let denyUpgrade = false;

        async function stopService() {
          if (!service) return;
          const proc = service;
          service = null;
          proc.stdin.end();
          await Promise.race([
            new Promise((r) => proc.once("exit", r)),
            new Promise((r) => setTimeout(() => { proc.kill(); r(); }, 3000)),
          ]);
        }

        async function startService(identity) {
          await stopService();
          service = spawn(process.execPath, [join(process.cwd(), "packages/service/dist/service.mjs")], {
            stdio: ["pipe", "pipe", "pipe"],
          });
          const lines = createInterface({ input: service.stdout });
          const listening = new Promise((resolve, reject) => {
            lines.on("line", (line) => {
              try {
                const msg = JSON.parse(line);
                if (msg.event === "listening") resolve(msg.port);
              } catch {}
            });
            service.once("exit", (code) => reject(new Error("service exited " + code)));
          });
          service.stdin.write(JSON.stringify({
            secret,
            webRoot: join(process.cwd(), "packages/web/dist"),
            dataFolder: dir,
            version: "0.1.0",
            mobileIdentity: { key: identity.key, cert: identity.cert },
            stableIPv6: detectedV6,
          }) + "\n");
          loopbackPort = await listening;
        }

        async function admin(path, method = "GET", body, port = loopbackPort) {
          const res = await fetch("http://127.0.0.1:" + port + path, {
            method,
            headers: {
              Cookie: "margent_secret=" + secret,
              ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          });
          const text = await res.text();
          return { status: res.status, body: text ? JSON.parse(text) : null };
        }

        await startService(primaryId);
        const status = await admin("/api/mobile");
        const addresses = status.body?.addresses ?? [];
        const ipv4 = addresses.find((a) => !a.includes(":"));
        // A VPN can advertise a local IPv6 address without routing connections back to it.
        // Use the service transport's address provider to exercise IPv6 on every test host.
        let ipv6;
        async function ipv6Code(port) {
          const root = join(process.cwd(), "packages/service");
          const require = createRequire(join(root, "package.json"));
          const outfile = join(dir, "transport.cjs");
          await require("esbuild").build({
            entryPoints: [join(root, "src/transport.ts")], outfile,
            bundle: true, platform: "node", format: "cjs", target: "node22.19"
          });
          const dataFolder = mkdtempSync(join(dir, "ipv6-"));
          ipv6 = await require(outfile).startTransport({
            secret, webRoot: join(process.cwd(), "packages/web/dist"), log: console.error, handlers: () => ({}),
            mobile: { dataFolder, identity: primaryId, addresses: async () => ["::1"] },
          });
          const result = await admin("/api/mobile", "PUT", {address:"::1", port}, ipv6.port);
          if (result.status !== 204) throw new Error("The IPv6 loopback listener did not start.");
          return admin("/api/mobile/code", "POST", undefined, ipv6.port);
        }
        if (!ipv4) throw new Error("No non-loopback IPv4 address available for mobile service test");

        let altRequests = 0;
        const altServer = createHttpsServer({ key: primaryId.key, cert: primaryId.cert }, (req, res) => {
          altRequests++;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ leaked: true }));
        });
        await new Promise((r) => altServer.listen(0, ipv4, r));
        const altPort = altServer.address().port;

        const redirectServer = createHttpsServer({ key: primaryId.key, cert: primaryId.cert }, (req, res) => {
          res.writeHead(307, { Location: "https://" + ipv4 + ":" + altPort + req.url });
          res.end();
        });
        await new Promise((r) => redirectServer.listen(0, ipv4, r));
        const redirectPort = redirectServer.address().port;

        const incompatServer = createHttpsServer({ key: primaryId.key, cert: primaryId.cert }, (req, res) => {
          res.writeHead(409, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ deviceId: "a".repeat(32), update: "desktop" }));
        });
        await new Promise((r) => incompatServer.listen(0, ipv4, r));
        const incompatPort = incompatServer.address().port;

        const rl = createInterface({ input: process.stdin });
        process.stdout.write(JSON.stringify({
          ready: true,
          pin: primaryId.pin,
          ipv4,
          altPort,
          redirectPort,
          incompatPort,
        }) + "\n");

        rl.on("line", async (line) => {
          const cmd = JSON.parse(line);
          try {
            if (cmd.op === "enable") {
              const res = await admin("/api/mobile", "PUT", { address: cmd.address, port: cmd.port });
              process.stdout.write(JSON.stringify({ ok: true, res }) + "\n");
            } else if (cmd.op === "ipv6Code") {
              const res = await ipv6Code(cmd.port);
              process.stdout.write(JSON.stringify({ ok: true, res }) + "\n");
            } else if (cmd.op === "tunnel") {
              const res = await admin("/api/mobile", "PUT", {
                address: "127.0.0.1", port: cmd.port, publicOrigin: "https://books.example.com"
              });
              const id = makeIdentity(undefined, true);
              const edge = createEdge(id, (phone) => {
                if (denyUpgrade) {
                  phone.once("data", () => phone.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n"));
                  return;
                }
                const desktop = connect(cmd.port, "127.0.0.1");
                desktop.on("error", () => phone.destroy());
                phone.on("error", () => desktop.destroy());
                phone.pipe(desktop).pipe(phone);
              });
              await new Promise((r) => edge.listen(0, "127.0.0.1", r));
              process.stdout.write(JSON.stringify({ ok: true, res, cert: id.cert, port: edge.address().port }) + "\n");
            } else if (cmd.op === "denyUpgrade") {
              denyUpgrade = cmd.deny;
              process.stdout.write(JSON.stringify({ ok: true }) + "\n");
            } else if (cmd.op === "code") {
              const res = await admin("/api/mobile/code", "POST");
              process.stdout.write(JSON.stringify({ ok: true, res }) + "\n");
            } else if (cmd.op === "revoke") {
              const res = await admin("/api/mobile/devices/" + cmd.deviceId, "DELETE");
              process.stdout.write(JSON.stringify({ ok: true, res }) + "\n");
            } else if (cmd.op === "reissue") {
              const renewed = makeIdentity(primaryId.key);
              await startService(renewed);
              // The loopback listener can be ready before the saved mobile endpoint has rebound.
              const deadline = Date.now() + 5000;
              while (!(await admin("/api/mobile")).body?.online) {
                if (Date.now() >= deadline) throw new Error("Mobile listener did not restart.");
                await new Promise((resolve) => setTimeout(resolve, 50));
              }
              process.stdout.write(JSON.stringify({ ok: true, pin: renewed.pin }) + "\n");
            } else if (cmd.op === "altCount") {
              process.stdout.write(JSON.stringify({ ok: true, count: altRequests }) + "\n");
            } else if (cmd.op === "quit") {
              altServer.close();
              redirectServer.close();
              incompatServer.close();
              await ipv6?.close();
              await stopService();
              rmSync(dir, { recursive: true, force: true });
              process.exit(0);
            }
          } catch (err) {
            process.stdout.write(JSON.stringify({ ok: false, error: String(err) }) + "\n");
          }
        });
        """.trimIndent()

      scriptFile = File.createTempFile("margent-android-harness-", ".mjs")
      scriptFile.writeText(script, Charsets.UTF_8)
      process = ProcessBuilder("node", scriptFile.absolutePath)
        .directory(repoRoot)
        .redirectErrorStream(false)
        .start()
      reader = BufferedReader(InputStreamReader(process.inputStream))
      writer = OutputStreamWriter(process.outputStream)
    }

    fun readLineJson(): JsonObject {
      val line = reader.readLine()
        ?: error("Harness exited prematurely: ${process.errorStream.bufferedReader().readText()}")
      return json.parseToJsonElement(line).jsonObject
    }

    fun command(payload: String): JsonObject {
      writer.write(payload + "\n")
      writer.flush()
      return readLineJson()
    }

    override fun close() {
      runCatching {
        writer.write("""{"op":"quit"}""" + "\n")
        writer.flush()
      }
      process.waitFor(5, TimeUnit.SECONDS)
      process.destroyForcibly()
      scriptFile.delete()
    }
  }

  private fun freePort(): Int = java.net.ServerSocket(0).use { it.localPort }

  @Test
  fun pinnedSessionThroughSeparateTlsEdge() = runBlocking {
    ServiceHarness(repoRoot()).use { harness ->
      harness.readLineJson()
      val edge = harness.command("""{"op":"tunnel","port":${freePort()}}""")
      assertEquals(204, edge["res"]!!.jsonObject["status"]!!.jsonPrimitive.int)
      val port = edge["port"]!!.jsonPrimitive.int
      val cert = CertificateFactory.getInstance("X.509")
        .generateCertificate(edge["cert"]!!.jsonPrimitive.content.byteInputStream())
      val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
        load(null)
        setCertificateEntry("edge", cert)
      }
      val managers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
        .apply { init(store) }.trustManagers
      val tls = SSLContext.getInstance("TLS").apply { init(null, managers, null) }
      val client = OkHttpClient.Builder()
        .sslSocketFactory(tls.socketFactory, managers.single() as X509TrustManager)
        .build()
      val relay = WebSocket.Factory { request, listener ->
        check(request.url.toString() == "https://books.example.com/mobile/tunnel")
        check(request.header("Authorization") == null)
        client.newWebSocket(
          request.newBuilder().url("https://127.0.0.1:$port/mobile/tunnel")
            .header("Host", "books.example.com").build(), listener,
        )
      }
      val payload = harness.command("""{"op":"code"}""")["res"]!!.jsonObject["body"]!!.toString()
      val code = (PairingCode.decode(payload) as PairingCode.Scan.Pair).code
      val wrong = PinnedConnection(code.endpoint, "0".repeat(64), relayFactory = relay)
      try {
        assertEquals(HostClient.Pairing.IdentityChanged, HostClient(wrong).pair(code.secret, "Phone", null))
      } finally {
        wrong.invalidate()
      }
      val conn = PinnedConnection(code.endpoint, code.pin, relayFactory = relay)
      try {
        val paired = HostClient(conn).pair(code.secret, "Phone", null) as HostClient.Pairing.Paired
        assertEquals(HostClient.Check.Ready, HostClient(conn).checkSession(paired.credential))
        assertTrue(!conn.contains(code.endpoint.url("/mobile/session")))
        val open = CountDownLatch(1)
        val events = conn.webSocketClient.newWebSocket(
          Request.Builder().url(conn.endpoint.url("/events", "clientId=via-tunnel"))
            .header("Authorization", "Bearer ${paired.credential}").build(),
          object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
              if (text.contains("hello")) open.countDown()
            }
          },
        )
        assertTrue(open.await(8, TimeUnit.SECONDS))
        events.cancel()
        // An HTTP error from the edge must never delete the saved enrollment.
        harness.command("""{"op":"denyUpgrade","deny":true}""")
        val reconnect = PinnedConnection(code.endpoint, code.pin, relayFactory = relay)
        try {
          val check = HostClient(reconnect)
          assertTrue(check.checkSession(paired.credential) is HostClient.Check.Unreachable)
          harness.command("""{"op":"denyUpgrade","deny":false}""")
          assertEquals(HostClient.Check.Ready, check.checkSession(paired.credential))
        } finally {
          reconnect.invalidate()
        }
      } finally {
        conn.invalidate()
      }
    }
  }

  @Test
  fun fullProtocolLifecycleAgainstRealService() = runBlocking {
    val root = repoRoot()
    ServiceHarness(root).use { harness ->
      val init = harness.readLineJson()
      val pin = init["pin"]!!.jsonPrimitive.content
      val ipv4 = init["ipv4"]!!.jsonPrimitive.content
      val altPort = init["altPort"]!!.jsonPrimitive.int
      val redirectPort = init["redirectPort"]!!.jsonPrimitive.int
      val incompatPort = init["incompatPort"]!!.jsonPrimitive.int

      val port1 = freePort()
      val enable1 = harness.command("""{"op":"enable","address":"$ipv4","port":$port1}""")
      assertTrue(enable1["res"]!!.jsonObject["status"]!!.jsonPrimitive.int in listOf(200, 204))

      val codeResp1 = harness.command("""{"op":"code"}""")
      val codeJson1 = codeResp1["res"]!!.jsonObject["body"]!!.toString()
      val scan1 = PairingCode.decode(codeJson1)
      assertTrue("Expected Pair scan, got $scan1", scan1 is PairingCode.Scan.Pair)
      val code1 = (scan1 as PairingCode.Scan.Pair).code
      assertEquals(pin, code1.pin)

      // 1. Mismatched pin must fail handshake BEFORE sending secret (so the code stays unused).
      val wrongPin = if (pin.startsWith('0')) "1" + pin.substring(1) else "0" + pin.substring(1)
      val wrongConn = PinnedConnection(code1.endpoint, wrongPin, disableSessionResumption = true)
      try {
        val res = HostClient(wrongConn).pair(code1.secret, "Android Test", proof = null)
        assertEquals(HostClient.Pairing.IdentityChanged, res)
        assertTrue(wrongConn.mismatches >= 1)
      } finally {
        wrongConn.invalidate()
      }

      // 2. Valid pin redeems the still-unused code.
      val conn1 = PinnedConnection(code1.endpoint, code1.pin)
      val enrolled: HostClient.Pairing.Paired
      try {
        val res = HostClient(conn1).pair(code1.secret, "Android Test", proof = null)
        assertTrue("Expected Paired, got $res", res is HostClient.Pairing.Paired)
        enrolled = res as HostClient.Pairing.Paired

        // 3. Reusing the same single-use code returns Refused (403).
        val reused = HostClient(conn1).pair(code1.secret, "Android Test", proof = null)
        assertEquals(HostClient.Pairing.Refused, reused)

        // 4. Authenticated session check succeeds.
        assertEquals(HostClient.Check.Ready, HostClient(conn1).checkSession(enrolled.credential))

        // 5. Redirect to alternate port with same key must NOT be followed; altPort gets 0 requests.
        val redirectEndpoint = CanonicalEndpoint.parse("https://$ipv4:$redirectPort")!!
        val redirectConn = PinnedConnection(redirectEndpoint, pin)
        try {
          val redirectCheck = HostClient(redirectConn).checkSession(enrolled.credential)
          assertTrue(redirectCheck is HostClient.Check.Unreachable)
        } finally {
          redirectConn.invalidate()
        }
        val altCount = harness.command("""{"op":"altCount"}""")["count"]!!.jsonPrimitive.int
        assertEquals(0, altCount)

        // 6. Direct call to alternate port on conn1 must be blocked by URL confinement.
        val confined = runCatching {
          conn1.httpClient.newCall(
            Request.Builder().url("https://$ipv4:$altPort/mobile/session").build(),
          ).execute().close()
        }
        assertTrue(confined.isFailure)
        assertEquals(0, harness.command("""{"op":"altCount"}""")["count"]!!.jsonPrimitive.int)

        // 7. 409 incompatibility preserves pairing and identifies update target.
        val incompatEndpoint = CanonicalEndpoint.parse("https://$ipv4:$incompatPort")!!
        val incompatConn = PinnedConnection(incompatEndpoint, pin)
        try {
          assertEquals(
            HostClient.Check.Incompatible(UpdateTarget.DESKTOP),
            HostClient(incompatConn).checkSession(enrolled.credential),
          )
        } finally {
          incompatConn.invalidate()
        }

        // 8. Reissue certificate with the same P-256 key -> pin still matches and session stays Ready.
        val reissued = harness.command("""{"op":"reissue"}""")
        assertEquals(pin, reissued["pin"]!!.jsonPrimitive.content)
        val freshConn = PinnedConnection(code1.endpoint, pin, disableSessionResumption = true)
        try {
          assertEquals(
            HostClient.Check.Ready,
            HostClient(freshConn).checkSession(enrolled.credential),
          )
        } finally {
          freshConn.invalidate()
        }

        // 9. Move desktop to a new port (same pin), verify proof preserves deviceId.
        val port2 = freePort()
        assertTrue(
          harness.command("""{"op":"enable","address":"$ipv4","port":$port2}""")["res"]!!
            .jsonObject["status"]!!.jsonPrimitive.int in listOf(200, 204),
        )
        val code2 = (PairingCode.decode(
          harness.command("""{"op":"code"}""")["res"]!!.jsonObject["body"]!!.toString(),
        ) as PairingCode.Scan.Pair).code
        val conn2 = PinnedConnection(code2.endpoint, code2.pin)
        try {
          assertEquals(
            HostClient.Check.Ready,
            HostClient(conn2).checkSession(enrolled.credential),
          )
          val repaired = HostClient(conn2).pair(code2.secret, "Android Test", proof = enrolled.credential)
          assertTrue(repaired is HostClient.Pairing.Paired)
          assertEquals(enrolled.deviceId, (repaired as HostClient.Pairing.Paired).deviceId)

          // 10. Open authenticated WSS /events, then revoke -> observe close code 4001 and 401 check.
          val opened = CountDownLatch(1)
          val closed = CountDownLatch(1)
          val closeCode = AtomicInteger(0)
          val ws = conn2.webSocketClient.newWebSocket(
            Request.Builder()
              .url(code2.endpoint.url("/events", "clientId=android-test"))
              .header("Authorization", "Bearer ${repaired.credential}")
              .build(),
            object : WebSocketListener() {
              override fun onOpen(webSocket: WebSocket, response: Response) {
                opened.countDown()
              }

              override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                closeCode.set(code)
                webSocket.close(1000, null)
                closed.countDown()
              }

              override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (closeCode.get() == 0) closeCode.set(code)
                closed.countDown()
              }
            },
          )
          assertTrue("WSS should open", opened.await(5, TimeUnit.SECONDS))
          assertEquals(
            204,
            harness.command("""{"op":"revoke","deviceId":"${repaired.deviceId}"}""")["res"]!!
              .jsonObject["status"]!!.jsonPrimitive.int,
          )
          assertTrue("WSS should close on revocation", closed.await(5, TimeUnit.SECONDS))
          assertEquals(MobileVersions.REVOKED_CLOSE_CODE, closeCode.get())
          ws.cancel()
          assertEquals(
            HostClient.Check.Revoked,
            HostClient(conn2).checkSession(repaired.credential),
          )
        } finally {
          conn2.invalidate()
        }

        // 11. Bracketed IPv6 pairing and a session check use the same production TLS transport.
        val code = harness.command("""{"op":"ipv6Code","port":${freePort()}}""")
        assertTrue("Could not start the IPv6 fixture", code["ok"]?.jsonPrimitive?.content == "true")
        val response = code["res"]!!.jsonObject
        assertEquals(200, response["status"]!!.jsonPrimitive.int)
        val scan = PairingCode.decode(response["body"]!!.toString())
        assertTrue(scan is PairingCode.Scan.Pair)
        val v6Code = (scan as PairingCode.Scan.Pair).code
        assertEquals("[::1]", v6Code.endpoint.displayHost)
        val v6Conn = PinnedConnection(v6Code.endpoint, v6Code.pin)
        try {
          val pair = HostClient(v6Conn).pair(v6Code.secret, "Android IPv6", proof = null)
          assertTrue("IPv6 pairing failed", pair is HostClient.Pairing.Paired)
          assertEquals(
            HostClient.Check.Ready,
            HostClient(v6Conn).checkSession((pair as HostClient.Pairing.Paired).credential),
          )
        } finally {
          v6Conn.invalidate()
        }
      } finally {
        conn1.invalidate()
      }
    }
  }
}
