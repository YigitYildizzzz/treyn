// Draws the Wallet pass artwork. For each tier it draws the TREYN wordmark (logo.png) and
// the strip of engraved arcs (strip.png), each at 1x, 2x and 3x.
//
// The colours and the curve are the app's own: MembershipTier.swift, and
// EngravedRoutePattern in MembershipCardView.swift. So the card in Wallet is the card in
// the app. Run again after either changes:
//
//   swift server/assets/wallet/render.swift server/assets/wallet
import AppKit

let output = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "."

func colour(_ hex: UInt32, _ alpha: CGFloat) -> NSColor {
    NSColor(srgbRed: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha)
}

struct Tier {
    let name: String
    /// The card's colour. The strip is filled with it: Wallet picks the colour of the text
    /// over a strip from the strip itself, and treats a see-through one as dark.
    let base: NSColor
    let ink: NSColor
    /// Darker than the app's sheen. Wallet draws the pass flat, without the app's lighting,
    /// and lines that faint would vanish.
    let engraving: NSColor
}

let tiers = [
    Tier(name: "passenger", base: colour(0xEFE9DD, 1), ink: colour(0x17191C, 0.95), engraving: colour(0x000000, 0.07)),
    Tier(name: "explorer", base: colour(0x123328, 1), ink: colour(0xF4F0E9, 0.95), engraving: colour(0xFFFFFF, 0.09)),
    Tier(name: "cartographer", base: colour(0x17365E, 1), ink: colour(0xF4F0E9, 0.95), engraving: colour(0xFFFFFF, 0.09)),
    Tier(name: "archivist", base: colour(0x1A1C20, 1), ink: colour(0xF4F0E9, 0.95), engraving: colour(0xFFFFFF, 0.09)),
]

/// Draws at every scale Wallet asks for, in points, starting from a transparent canvas.
func render(_ name: String, in folder: String, size: CGSize, draw: (CGContext, CGSize) -> Void) {
    for scale in 1...3 {
        let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int(size.width) * scale, pixelsHigh: Int(size.height) * scale,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        rep.size = size
        NSGraphicsContext.saveGraphicsState()
        let context = NSGraphicsContext(bitmapImageRep: rep)!
        NSGraphicsContext.current = context
        draw(context.cgContext, size)
        NSGraphicsContext.restoreGraphicsState()
        let file = scale == 1 ? "\(name).png" : "\(name)@\(scale)x.png"
        try! rep.representation(using: .png, properties: [:])!
            .write(to: URL(fileURLWithPath: "\(folder)/\(file)"))
    }
}

// The app sets "TREYN" in the system serif, semibold, tracked 3.2.
let size: CGFloat = 21
let system = NSFont.systemFont(ofSize: size, weight: .semibold)
let serif = system.fontDescriptor.withDesign(.serif).flatMap { NSFont(descriptor: $0, size: size) } ?? system

for tier in tiers {
    let folder = "\(output)/\(tier.name)"
    try! FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)

    let wordmark = NSAttributedString(string: "TREYN", attributes: [
        .font: serif, .kern: 3.2, .foregroundColor: tier.ink,
    ])
    let measured = wordmark.size()
    render("logo", in: folder, size: CGSize(width: ceil(measured.width), height: 32)) { _, canvas in
        wordmark.draw(at: CGPoint(x: 0, y: (canvas.height - measured.height) / 2))
    }

    // The strip is a window onto the app's card: same curve, drawn across a card-shaped
    // rectangle, showing the band between the logo and the status line.
    render("strip", in: folder, size: CGSize(width: 375, height: 123)) { context, canvas in
        context.setFillColor(tier.base.cgColor)
        context.fill(CGRect(origin: .zero, size: canvas))
        context.translateBy(x: 0, y: canvas.height)
        context.scaleBy(x: 1, y: -1)
        context.translateBy(x: 0, y: -60)

        let card = CGRect(x: 0, y: 0, width: canvas.width, height: canvas.width / 1.586)
        let path = CGMutablePath()
        let count = 7
        for i in 0..<count {
            let progress = CGFloat(i) / CGFloat(count - 1)
            path.move(to: CGPoint(x: card.minX - card.width * 0.1, y: card.maxY * (0.42 + progress * 0.62)))
            path.addQuadCurve(
                to: CGPoint(x: card.maxX + card.width * 0.1, y: card.maxY * (0.08 + progress * 0.62)),
                control: CGPoint(x: card.midX, y: card.maxY * (0.05 + progress * 0.52)))
        }
        context.addPath(path)
        context.setStrokeColor(tier.engraving.cgColor)
        context.setLineWidth(1)
        context.strokePath()
    }
}
print("drew \(tiers.count) tiers into \(output)")
