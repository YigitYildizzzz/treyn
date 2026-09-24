import SwiftUI

/// TREYN's colour system.
///
/// The base is warm paper rather than neutral grey: the product is an archive, and
/// archives are made of paper, not glass. Every surface carries a little warmth so
/// that the deep navy and forest accents read as ink and cloth rather than as UI chrome.
///
/// Light and dark are authored as two deliberate palettes, not one inverted through a
/// filter. Dark mode is warm charcoal — pure black would make the brass look radioactive.
nonisolated enum Palette {

    // MARK: Surfaces

    /// The page itself. Warm off-white, the colour of good ticket stock.
    static let paper = adaptive(light: 0xFAF7F2, dark: 0x14120F)

    /// Cards and rows that sit above the page.
    static let surface = adaptive(light: 0xFFFFFF, dark: 0x1D1A16)

    /// A surface pressed *into* the page — search fields, empty wells.
    static let sunken = adaptive(light: 0xF2EDE4, dark: 0x100E0C)

    // MARK: Ink

    /// Primary text. Near-black with a hint of blue so it doesn't muddy against the paper.
    static let ink = adaptive(light: 0x17191C, dark: 0xF5F1EA)

    /// Supporting text: dates, operators, secondary metadata.
    static let inkSecondary = adaptive(light: 0x676C73, dark: 0xA29B90)

    /// Hints and disabled states. Never used for anything the user must read.
    static let inkTertiary = adaptive(light: 0x9AA0A6, dark: 0x6E675E)

    // MARK: Structure

    /// Hairline rules and dividers. Warm, so it belongs to the paper.
    static let rule = adaptive(light: 0xE4DFD6, dark: 0x2E2A24)

    /// A heavier border for things that need to feel contained.
    static let ruleStrong = adaptive(light: 0xD3CCBE, dark: 0x3C3730)

    // MARK: Accents

    /// Actions, links, the active tab. Passport navy.
    static let navy = adaptive(light: 0x17365E, dark: 0x9FBBE4)

    /// The membership card. Deep forest, close to bottle green.
    static let forest = Color(hex: 0x123328)

    /// Status, milestones, the foil on the card. Brass, not gold — gold reads cheap.
    static let brass = adaptive(light: 0xA8762F, dark: 0xD0A053)

    /// Destructive actions and hard errors only.
    static let alert = adaptive(light: 0xA6342B, dark: 0xE08A80)

    /// Fields the parser is unsure about. Deliberately *not* red — an uncertain field is
    /// not an error, it is a question, and colouring it red teaches people to panic.
    static let unverified = adaptive(light: 0xB07A16, dark: 0xE0B35C)

    // MARK: Transport modes
    //
    // Each mode gets a hue so the atlas and the route lines are readable at a glance.
    // They are all desaturated into the same family so a mixed journey doesn't look
    // like a pack of highlighters.

    static func mode(_ mode: TransportMode) -> Color {
        switch mode {
        case .flight: adaptive(light: 0x2C5C8F, dark: 0x7FA8D4)
        case .train:  adaptive(light: 0x2F6B4F, dark: 0x7FC0A0)
        case .bus:    adaptive(light: 0x8A5A2B, dark: 0xD0A070)
        case .ferry:  adaptive(light: 0x2A6B77, dark: 0x7CC0CC)
        case .stay:   adaptive(light: 0x6B4A7C, dark: 0xB699C7)
        }
    }

    // MARK: Plumbing

    private static func adaptive(light: UInt32, dark: UInt32) -> Color {
        Color(UIColor { trait in
            trait.userInterfaceStyle == .dark
                ? UIColor(Color(hex: dark))
                : UIColor(Color(hex: light))
        })
    }
}

nonisolated extension Color {
    init(hex: UInt32) {
        self.init(
            .sRGB,
            red:   Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >>  8) & 0xFF) / 255,
            blue:  Double( hex        & 0xFF) / 255,
            opacity: 1
        )
    }
}
