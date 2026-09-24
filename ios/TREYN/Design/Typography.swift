import SwiftUI

/// TREYN's type system.
///
/// Two families, used for two different jobs:
///
/// - **New York** (`.serif`) carries everything that belongs to the *record*: place names,
///   journey titles, the big numbers in the atlas. It is what makes the archive feel
///   written down rather than rendered.
/// - **SF Pro** carries everything that belongs to the *interface*: labels, buttons,
///   captions, anything the user acts on rather than reads.
///
/// Both ship with the system, so Dynamic Type, optical sizing and every non-Latin script
/// keep working for free. Nothing here hardcodes a point size that Dynamic Type can't move.
enum Type {

    // MARK: Editorial — the record

    /// Reserved for one number or one place name per screen. Atlas headline figures.
    static let display = Font.system(.largeTitle, design: .serif, weight: .semibold)

    /// Screen titles and journey names.
    static let title = Font.system(.title2, design: .serif, weight: .semibold)

    /// Place names inside a route: "İstanbul", "Paris".
    static let place = Font.system(.title3, design: .serif, weight: .medium)

    /// Section headings inside a scroll view.
    static let section = Font.system(.headline, design: .serif, weight: .semibold)

    // MARK: Interface — the controls

    static let body = Font.system(.body)
    static let bodyEmphasis = Font.system(.body, weight: .medium)
    static let callout = Font.system(.subheadline)
    static let label = Font.system(.footnote, weight: .medium)
    static let caption = Font.system(.caption)

    /// Small all-caps run-in headers. Always paired with `.treynEyebrow()`, which adds the
    /// tracking — capitals without extra letterspacing look cramped at this size.
    static let eyebrow = Font.system(.caption2, weight: .semibold)

    // MARK: Data — times, dates, durations, codes
    //
    // Tabular figures so that a column of departure times lines up on the digit rather
    // than wobbling. This is most of what makes a schedule look trustworthy.

    static let figure = Font.system(.body, design: .default, weight: .medium).monospacedDigit()
    static let figureSmall = Font.system(.footnote, weight: .medium).monospacedDigit()
    static let figureLarge = Font.system(.title, design: .serif, weight: .semibold).monospacedDigit()

    /// Booking references, member numbers, flight numbers. Fixed width, wide tracking.
    static let code = Font.system(.footnote, design: .monospaced, weight: .medium)
}

extension View {
    /// All-caps eyebrow with the tracking that makes small capitals legible.
    func treynEyebrow(_ color: Color = Palette.inkTertiary) -> some View {
        self.font(Type.eyebrow)
            .tracking(0.8)
            .textCase(.uppercase)
            .foregroundStyle(color)
    }

    /// Tightens tracking on large serif text. Display sizes need negative tracking or the
    /// letters drift apart; this is the same optical correction a print designer would make.
    func treynDisplayTracking() -> some View {
        self.tracking(-0.4)
    }
}

/// Spacing scale. A 4pt base, but only these steps — an arbitrary 13pt gap somewhere is
/// how a layout starts to look accidental.
enum Space {
    static let xs: CGFloat = 4
    static let s: CGFloat = 8
    static let m: CGFloat = 12
    static let l: CGFloat = 16
    static let xl: CGFloat = 24
    static let xxl: CGFloat = 32
    static let xxxl: CGFloat = 48

    /// The page gutter. Everything that isn't deliberately full-bleed aligns to this.
    static let gutter: CGFloat = 20
}

/// Corner radii. Cards are softly rounded; the membership card is rounder, closer to a
/// real credit card's 3.18mm radius scaled up.
enum Radius {
    static let small: CGFloat = 8
    static let medium: CGFloat = 14
    static let large: CGFloat = 20
    static let card: CGFloat = 22
}
