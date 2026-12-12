package app.margent.android.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PairingCodeTest {
  private val validPin = "a".repeat(64)
  private val validSecret = "0123456789abcdef".repeat(4)

  @Test
  fun decodesValidIpv4AndIpv6Codes() {
    val ipv4 = PairingCode.decode(
      """{"version":1,"endpoint":"https://192.168.1.42:4318","pin":"$validPin","secret":"$validSecret"}""",
    )
    assertTrue(ipv4 is PairingCode.Scan.Pair)
    val ipv4Code = (ipv4 as PairingCode.Scan.Pair).code
    assertEquals("https://192.168.1.42:4318", ipv4Code.endpoint.origin)
    assertEquals("192.168.1.42", ipv4Code.endpoint.bareHost)
    assertEquals("192.168.1.42", ipv4Code.endpoint.displayHost)
    assertEquals(4318, ipv4Code.endpoint.port)

    val ipv6 = PairingCode.decode(
      """{"version":1,"endpoint":"https://[fd00::1]:8443","pin":"$validPin","secret":"$validSecret"}""",
    )
    assertTrue(ipv6 is PairingCode.Scan.Pair)
    val ipv6Code = (ipv6 as PairingCode.Scan.Pair).code
    assertEquals("https://[fd00::1]:8443", ipv6Code.endpoint.origin)
    assertEquals("fd00::1", ipv6Code.endpoint.bareHost)
    assertEquals("[fd00::1]", ipv6Code.endpoint.displayHost)
    assertEquals(8443, ipv6Code.endpoint.port)
  }

  @Test
  fun classifiesVersionBeforeCheckingV1Fields() {
    assertEquals(
      PairingCode.Scan.Update(UpdateTarget.PHONE),
      PairingCode.decode("""{"version":3}"""),
    )
    assertEquals(
      PairingCode.Scan.Update(UpdateTarget.DESKTOP),
      PairingCode.decode("""{"version":0,"endpoint":"not-even-a-url"}"""),
    )
  }

  @Test
  fun tunnelCodesRequireHttpsDnsAndVersionTwo() {
    fun scan(version: Int, endpoint: String) = PairingCode.decode(
      """{"version":$version,"endpoint":"$endpoint","pin":"$validPin","secret":"$validSecret"}""",
    )
    val remote = "https://books.example.com"
    val code = (scan(2, remote) as PairingCode.Scan.Pair).code
    assertTrue(code.endpoint.tunneled)
    assertEquals(remote, code.endpoint.origin)
    assertEquals(PairingCode.Scan.Invalid, scan(1, remote))
    for (bad in listOf("https://127.0.0.1:8443", "https://127.0.0.1", "https://a..com",
        "http://example.com", "https://user@example.com", "$remote:443", "$remote/", "$remote?q")) {
      assertEquals(PairingCode.Scan.Invalid, scan(2, bad))
    }
  }

  @Test
  fun rejectsMalformedVersionsAndEndpoints() {
    assertEquals(PairingCode.Scan.Invalid, PairingCode.decode("""{"version":"1"}"""))
    assertEquals(PairingCode.Scan.Invalid, PairingCode.decode("""{"version":true}"""))
    assertEquals(PairingCode.Scan.Invalid, PairingCode.decode("""{"version":1.5}"""))
    assertEquals(PairingCode.Scan.Invalid, PairingCode.decode("""{"version":-1}"""))
    assertEquals(PairingCode.Scan.Invalid, PairingCode.decode("not json"))

    assertNull(CanonicalEndpoint.parse("http://192.168.1.1:4318"))
    assertNull(CanonicalEndpoint.parse("https://example.com:4318"))
    assertNull(CanonicalEndpoint.parse("https://192.168.1.1:443"))
    assertNull(CanonicalEndpoint.parse("https://192.168.1.1:65536"))
    assertNull(CanonicalEndpoint.parse("https://192.168.1.256:4318"))
    assertNull(CanonicalEndpoint.parse("https://192.168.1.1:4318/"))
    assertNull(CanonicalEndpoint.parse("https://user@192.168.1.1:4318"))
    assertNotNull(CanonicalEndpoint.parse("https://[::1]:1024"))
  }

  @Test
  fun sanitizesDeviceNames() {
    assertEquals("Pixel 9", MobileVersions.sanitizeDeviceName("  Pixel\u0000 9\n "))
    assertEquals("Android", MobileVersions.sanitizeDeviceName("\u0007  \r\n"))
    assertEquals(100, MobileVersions.sanitizeDeviceName("x".repeat(150)).length)
  }
}
