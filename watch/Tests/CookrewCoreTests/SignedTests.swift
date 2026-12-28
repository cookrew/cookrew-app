import CryptoKit
import Foundation
import Testing

@testable import CookrewCore

/** THE TOKEN STAYS ON THE WATCH (board L855). The Mac's own code made these: tests/watch-signed.test.ts holds the same words. */
@Suite("a signed request")
struct SignedTests {
  @Test("is the Mac's byte for byte")
  func vector() {
    #expect(requestSignature(
      token: "mac-token", method: "POST", target: "/api/terminal/t%201/input?a=b%20c", host: "192.168.2.40",
      milliseconds: 1_800_000_000_000, nonce: "nonce-0123456789abcdef", body: Data(#"{"text":"go on"}"#.utf8)) == "1 1800000000000 nonce-0123456789abcdef d6QZ4XZayfO-CcP77eXy00lrqtGrV-5IsRYK2AEsvZ4 Ph8V1eoibiXPWqxWu-ioJiq1_iSkwReGNEqdqjNXRSU 192.168.2.40")
  }

  @Test("a claim's secrets open with the key made for it alone, and an older Mac's open answer still reads")
  func claim() throws {
    let key = ClaimKey(try .init(rawRepresentation: Data(repeating: 7, count: 32)))
    #expect(key.field == "E75P6uryBMf9M1j8nAByGIHRdCeBKCJ-xnTzf3_pe20")
    let said = #"{"ok":true,"ek":"EkNFlBMoNlQlHp8jfAAKN3RefP3IqKANsRXazTtx11I","secrets":"GQQnJHo-FrUqEMLwM6I_lx7uI5BmM2d_JmeD2Jihmq2zLL2ww_UX7FedUVOZqVC36ZK94wGb5PTmZl0W9eLCzEIOXNi1i-32gY4u7GQoXVw","desktop":"Mac","bases":[]}"#
    let reply = try key.reply(Data(said.utf8))
    #expect(reply.token == "the-token" && reply.addressKey == "the-address-key" && reply.desktop == "Mac")
    #expect(throws: (any Error).self) { try ClaimKey().reply(Data(said.utf8)) }
    #expect(try ClaimKey().reply(Data(#"{"token":"open","desktop":"Mac","bases":[]}"#.utf8)).token == "open")
  }
}
