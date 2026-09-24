import SwiftUI

/// Earned travel tiers.
///
/// This mirrors `server/src/domain/tiers.ts` and must stay in step with it. The server
/// decides which tier a member holds; the app only draws it, so nothing here computes a
/// threshold. Drawing and deciding in two places is how the two drift apart.
///
/// The ladder runs paper -> forest -> navy -> graphite. Brass is constant on every card,
/// so the tier reads from the body colour alone and no legend is needed.
nonisolated enum MembershipTier: String, CaseIterable, Sendable {
    case passenger
    case explorer
    case cartographer
    case archivist

    /// The name printed on the card. A proper noun, so it is never localised.
    var displayName: String {
        switch self {
        case .passenger:    "Passenger"
        case .explorer:     "Explorer"
        case .cartographer: "Cartographer"
        case .archivist:    "Archivist"
        }
    }

    var style: TierCardStyle {
        switch self {
        case .passenger:
            // The entry card is paper, like a printed ticket. It is the only light one,
            // which is why every ink colour below has to be derived rather than assumed.
            TierCardStyle(base: 0xEFE9DD, ink: 0x17191C, accent: 0x8A5F22, isLight: true)
        case .explorer:
            TierCardStyle(base: 0x123328, ink: 0xF4F0E9, accent: 0xD9A65C, isLight: false)
        case .cartographer:
            TierCardStyle(base: 0x17365E, ink: 0xF4F0E9, accent: 0xD9A65C, isLight: false)
        case .archivist:
            TierCardStyle(base: 0x1A1C20, ink: 0xF4F0E9, accent: 0xD9A65C, isLight: false)
        }
    }
}

/// Everything the card needs to draw itself at one tier.
///
/// `ink(_:)` exists so the card never writes `Color.white.opacity(...)`: on the paper
/// card white is invisible, and a hardcoded white is exactly the bug that ships when a
/// light variant is added late.
nonisolated struct TierCardStyle: Sendable {
    let base: Color
    let ink: Color
    let accent: Color
    /// True when the body is light, so highlights and engraving have to invert.
    let isLight: Bool

    init(base: UInt32, ink: UInt32, accent: UInt32, isLight: Bool) {
        self.base = Color(hex: base)
        self.ink = Color(hex: ink)
        self.accent = Color(hex: accent)
        self.isLight = isLight
    }

    /// Card text at a given strength, in whichever ink this tier uses.
    func ink(_ opacity: Double) -> Color { ink.opacity(opacity) }

    /// The colour that reads *against* the accent capsule, for the plan badge.
    var onAccent: Color { isLight ? Color(hex: 0xFFFFFF) : Color(hex: 0x123328) }

    /// Sheen and engraving are white on a dark card and black on a light one.
    var sheen: Color { isLight ? .black : .white }
    var sheenStrength: Double { isLight ? 0.5 : 1.0 }

    /// The number is a brass gradient; its highlight has to differ per body colour or the
    /// middle stop disappears into the card.
    var numberHighlight: Color { isLight ? Color(hex: 0xC08A3A) : Color(hex: 0xF2DDB6) }
}
