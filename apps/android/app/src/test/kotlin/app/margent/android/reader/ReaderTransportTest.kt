package app.margent.android.reader

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReaderTransportTest {
  @Test
  fun rewritesCspAndStripsDesktopWssOrigin() {
    val desktop = "https://192.168.1.42:4318"
    val original =
      "default-src 'none'; script-src $desktop; style-src $desktop 'unsafe-inline'; " +
        "img-src $desktop data:; connect-src $desktop wss://192.168.1.42:4318; frame-ancestors 'none'"
    val rewritten = ReaderTransport.rewriteCsp(original, desktop)
    assertFalse("Desktop HTTPS origin must not remain in CSP", rewritten.contains("192.168.1.42"))
    assertFalse("Desktop WSS origin must be stripped", rewritten.contains("wss://"))
    assertTrue(
      "connect-src must permit only the isolated reader origin",
      rewritten.contains("connect-src https://reader.margent.internal;"),
    )
  }

  @Test
  fun rewritesIpv6CspAndStripsWss() {
    val desktop = "https://[fd00::1]:8443"
    val original = "connect-src $desktop wss://[fd00::1]:8443; img-src $desktop"
    val rewritten = ReaderTransport.rewriteCsp(original, desktop)
    assertFalse(rewritten.contains("fd00::1"))
    assertFalse(rewritten.contains("wss://"))
    assertEquals(
      "connect-src https://reader.margent.internal; img-src https://reader.margent.internal",
      rewritten,
    )
  }

  @Test
  fun normalizesOnlyApiPathsAndBlocksTraversalOrOverrides() {
    assertEquals("/api/library" to null, ReaderTransport.normalizeApiPath("/api/library"))
    assertEquals(
      "/api/sources/abc1234567/position" to "v=1",
      ReaderTransport.normalizeApiPath("/api/sources/abc1234567/position?v=1"),
    )
    assertNull(ReaderTransport.normalizeApiPath("https://evil.example/api/library"))
    assertNull(ReaderTransport.normalizeApiPath("//evil.example/api/library"))
    assertNull(ReaderTransport.normalizeApiPath("/api/../mobile/session"))
    assertNull(ReaderTransport.normalizeApiPath("/mobile/session"))
    assertNull(ReaderTransport.normalizeApiPath("/api\\library"))
  }

  @Test
  fun validatesExternalUrls() {
    assertTrue(ReaderTransport.isAllowedExternalUrl("https://example.com/path"))
    assertTrue(ReaderTransport.isAllowedExternalUrl("http://example.com"))
    assertTrue(ReaderTransport.isAllowedExternalUrl("mailto:reader@example.com"))
    assertFalse(ReaderTransport.isAllowedExternalUrl("mailto:   "))
    assertFalse(ReaderTransport.isAllowedExternalUrl("javascript:alert(1)"))
    assertFalse(ReaderTransport.isAllowedExternalUrl("file:///etc/hosts"))
    assertFalse(ReaderTransport.isAllowedExternalUrl("content://settings/system"))
    assertFalse(ReaderTransport.isAllowedExternalUrl("intent://scan/#Intent;end"))
  }

  @Test
  fun splitsContentTypeIntoMimeAndEncoding() {
    assertEquals("text/html" to "utf-8", ReaderTransport.splitContentType("text/html; charset=utf-8"))
    assertEquals("application/json" to "utf-8", ReaderTransport.splitContentType("application/json"))
    assertEquals("image/png" to null, ReaderTransport.splitContentType("image/png"))
  }
}
