import AppKit
import CoreImage.CIFilterBuiltins

let payload = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
let filter = CIFilter.qrCodeGenerator()
filter.message = payload
filter.correctionLevel = "M"
guard let code = filter.outputImage else { fatalError("Cannot encode QR payload.") }
let border = code.extent.insetBy(dx: -4, dy: -4)
let white = CIImage(color: .white).cropped(to: border)
let scaled = code.composited(over: white).transformed(by: .init(scaleX: 8, y: 8))
try CIContext().writePNGRepresentation(
    of: scaled, to: URL(fileURLWithPath: CommandLine.arguments[2]), format: .RGBA8,
    colorSpace: CGColorSpaceCreateDeviceRGB())
