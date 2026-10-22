import SwiftUI

// MARK: - Mode glyph

/// The circular badge that marks a transport mode.
///
/// Small, ringed, and filled with the mode's own colour. These are the punctuation of the
/// whole interface — they appear on route lines, in lists, in the atlas legend — so they
/// have to stay legible down to 18pt and stay recognisable in monochrome.
struct ModeGlyph: View {
    let mode: TransportMode
    var size: CGFloat = 26
    var filled: Bool = true

    var body: some View {
        ZStack {
            Circle()
                .fill(filled ? Palette.mode(mode).opacity(0.12) : Palette.surface)
                .overlay(Circle().strokeBorder(Palette.mode(mode).opacity(0.28), lineWidth: 1))
            Image(systemName: mode.symbol)
                .font(.system(size: size * 0.44, weight: .semibold))
                .foregroundStyle(Palette.mode(mode))
        }
        .frame(width: size, height: size)
        .accessibilityLabel(mode.label)
    }
}

// MARK: - Route summary

/// The horizontal chain of places and modes shown on a journey card.
///
/// `IST ✈ CDG 🚆 ASD` — this is the single most information-dense element in the app, and
/// the one that has to survive long city names, five-leg journeys and the largest Dynamic
/// Type size. It collapses to codes, and it scrolls rather than truncating, because a
/// truncated route is worse than no route.
struct RouteSummary: View {
    let journey: Journey

    private var stops: [(place: Place, mode: TransportMode?)] {
        var result: [(Place, TransportMode?)] = []
        for item in journey.items.sorted(by: { $0.timelinePosition < $1.timelinePosition }) {
            guard case .segment(let seg) = item else { continue }
            if result.isEmpty {
                result.append((seg.origin, nil))
            } else if result.last?.0.city != seg.origin.city {
                result.append((seg.origin, nil))
            }
            result.append((seg.destination, seg.mode))
        }
        return result
    }

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: Space.s) {
                ForEach(Array(stops.enumerated()), id: \.offset) { index, stop in
                    if let mode = stop.mode {
                        Connector(mode: mode)
                    }
                    Text(stop.place.shortLabel)
                        .font(Type.figureSmall)
                        .foregroundStyle(index == 0 || index == stops.count - 1
                                         ? Palette.ink : Palette.inkSecondary)
                }
            }
            .padding(.vertical, 2)
        }
        .scrollBounceBehavior(.basedOnSize)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibleRoute)
    }

    private var accessibleRoute: String {
        stops.map { stop in
            if let mode = stop.mode {
                String(localized: "\(stop.place.city) by \(mode.label)",
                       comment: "VoiceOver route step: destination, then transport mode")
            } else {
                stop.place.city
            }
        }.joined(separator: ", ")
    }

    private struct Connector: View {
        let mode: TransportMode

        var body: some View {
            HStack(spacing: 3) {
                line
                Image(systemName: mode.symbol)
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(Palette.mode(mode))
                line
            }
        }

        private var line: some View {
            Rectangle()
                .fill(Palette.ruleStrong)
                .frame(width: 10, height: 1)
        }
    }
}

// MARK: - Timeline rail

/// One node on the vertical timeline in a journey's detail view.
struct RailNode: View {
    let mode: TransportMode
    var isFirst = false
    var isLast = false

    var body: some View {
        VStack(spacing: 0) {
            connector.opacity(isFirst ? 0 : 1)
            ModeGlyph(mode: mode, size: 30)
                .background(Circle().fill(Palette.paper).padding(-3))
            connector.opacity(isLast ? 0 : 1)
        }
        .frame(width: 30)
    }

    private var connector: some View {
        Rectangle()
            .fill(Palette.rule)
            .frame(width: 1.5)
            .frame(maxHeight: .infinity)
    }
}

// MARK: - Evidence

/// A small chip stating how well-backed a record is.
///
/// Deliberately quiet. The point is that the information is *available*, not that the user
/// is nagged about it — most people will never tap it, and that's the correct outcome.
struct EvidenceChip: View {
    let level: EvidenceLevel
    var source: ImportSource?

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: level.symbol)
                .font(.system(size: 9, weight: .semibold))
            Text(source?.label ?? level.label)
                .font(Type.eyebrow)
                .tracking(0.3)
        }
        .foregroundStyle(tint)
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .background(
            Capsule().fill(tint.opacity(0.10))
        )
        .accessibilityLabel("Evidence: \(level.label)")
    }

    private var tint: Color {
        switch level {
        case .providerConfirmed: Palette.mode(.train)
        case .documentSupported: Palette.inkSecondary
        case .selfReported:      Palette.inkTertiary
        }
    }
}

/// Marks a field the parser wasn't sure about. Amber, never red: an uncertain value is a
/// question for the user, not a failure, and colouring it red trains people to dread the app.
struct NeedsReviewBadge: View {
    var count: Int = 1

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "questionmark.circle.fill")
                .font(.system(size: 10, weight: .semibold))
            Text(count == 1 ? "Check" : "\(count) to check")
                .font(Type.eyebrow)
                .tracking(0.3)
        }
        .foregroundStyle(Palette.unverified)
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .background(Capsule().fill(Palette.unverified.opacity(0.12)))
    }
}

// MARK: - Surfaces

extension View {
    /// The standard raised surface: white card, hairline border, whisper of a shadow.
    ///
    /// The border does the work, not the shadow. Heavy shadows on a warm paper background
    /// read as dirt rather than depth.
    func cardSurface(radius: CGFloat = Radius.large) -> some View {
        self
            .background(
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .fill(Palette.surface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .strokeBorder(Palette.rule, lineWidth: 1)
            )
            .shadow(color: .black.opacity(0.035), radius: 10, y: 3)
    }
}

extension View {
    /// The page itself: paper, reaching under the keyboard as well as under the bars.
    ///
    /// A plain `.background(Palette.paper)` stops where the keyboard begins. The keyboard
    /// floats with rounded corners, so past those corners shows whatever lies under the
    /// page — the system's white, or black in dark mode — and it reads as a fault around
    /// every text field. Paper has to go under the keyboard for its corners to show the
    /// page. Every screen's outermost background uses this.
    func pageBackground() -> some View {
        background(Palette.paper.ignoresSafeArea())
    }
}

/// A full-width hairline that respects the page gutter.
struct Hairline: View {
    var inset: CGFloat = 0
    var body: some View {
        Rectangle()
            .fill(Palette.rule)
            .frame(height: 1)
            .padding(.leading, inset)
    }
}

// MARK: - Headings

struct SectionHeader: View {
    let title: LocalizedStringKey
    var trailing: LocalizedStringKey?

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title).treynEyebrow(Palette.inkSecondary)
            Spacer()
            if let trailing {
                Text(trailing).treynEyebrow(Palette.inkTertiary)
            }
        }
    }
}

// MARK: - Stats

/// One figure in the atlas. Serif numeral, quiet label underneath.
struct StatTile: View {
    /// Already-formatted figure — locale handling happens in `Fmt`, not here.
    let value: String
    let label: LocalizedStringKey
    var caption: LocalizedStringKey?
    var tint: Color = Palette.ink

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value)
                .font(Type.figureLarge)
                .foregroundStyle(tint)
                .treynDisplayTracking()
                .contentTransition(.numericText())
            Text(label)
                .font(Type.label)
                .foregroundStyle(Palette.inkSecondary)
            if let caption {
                Text(caption)
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Interaction

/// Press feedback that lands on touch-down rather than on release.
///
/// The delay between a finger arriving and the interface acknowledging it is the single
/// biggest determinant of whether an app feels direct or dead. Scale is small (0.97) and
/// fast (a snappy spring in, a gentler one out).
struct Pressable: ButtonStyle {
    var scale: CGFloat = 0.97

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? scale : 1)
            .animation(configuration.isPressed
                       ? .spring(response: 0.18, dampingFraction: 0.7)
                       : .spring(response: 0.34, dampingFraction: 0.72),
                       value: configuration.isPressed)
    }
}

/// The app's primary action: filled navy, full width, generous tap target.
struct PrimaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Type.bodyEmphasis)
            .foregroundStyle(Palette.paper)
            .frame(maxWidth: .infinity)
            .frame(height: 50)
            .background(
                RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                    .fill(Palette.navy)
            )
            .opacity(configuration.isPressed ? 0.88 : 1)
            .scaleEffect(configuration.isPressed ? 0.985 : 1)
            .animation(.spring(response: 0.2, dampingFraction: 0.75), value: configuration.isPressed)
    }
}

/// Secondary action: outlined, same height so the two can sit side by side.
struct SecondaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Type.bodyEmphasis)
            .foregroundStyle(Palette.ink)
            .frame(maxWidth: .infinity)
            .frame(height: 50)
            .background(
                RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                    .fill(Palette.surface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                    .strokeBorder(Palette.ruleStrong, lineWidth: 1)
            )
            .opacity(configuration.isPressed ? 0.8 : 1)
            .animation(.spring(response: 0.2, dampingFraction: 0.75), value: configuration.isPressed)
    }
}

/// Which half of a date is being picked: the day, or the time.
enum DatePart: Hashable, Identifiable {
    case date, time
    var id: Self { self }
}

/// A date and a time as two chips that read the same everywhere — "10 Oct 2026", "14:05" —
/// each opening its picker in a small bubble over the screen.
///
/// Not the system's compact picker: that one prints today as "10 Oct 2026" and any other
/// day as "11.10.2026", changes its mind when the screen redraws, and cuts the text short
/// when squeezed, so two rows of one form read two different ways. And not a picker opened
/// inside the row: a row that grows moves its own label as it does.
struct DateChips: View {
    @Binding var selection: Date
    var components: DatePickerComponents = [.date, .hourAndMinute]

    @Environment(\.timeZone) private var timeZone
    @State private var open: DatePart?

    var body: some View {
        HStack(spacing: 6) {
            chip(selection.formatted(Date.FormatStyle(date: .abbreviated, time: .omitted, locale: Fmt.appLocale, timeZone: timeZone)), .date)
            if components.contains(.hourAndMinute) {
                chip(timeText, .time)
            }
        }
    }

    /// Two digits for the hour, as on a ticket and everywhere else in the app: "00:00",
    /// not "0:00" beside "22:00".
    private var timeText: String {
        var style = Date.FormatStyle.dateTime.hour(.twoDigits(amPM: .abbreviated)).minute(.twoDigits)
            .locale(Fmt.appLocale)
        style.timeZone = timeZone
        return selection.formatted(style)
    }

    private func chip(_ text: String, _ part: DatePart) -> some View {
        Button {
            open = part
        } label: {
            Text(text)
                .font(Type.body.monospacedDigit())
                .foregroundStyle(open == part ? Palette.navy : Palette.ink)
                .padding(.horizontal, 11)
                .padding(.vertical, 6)
                .background(Color(.tertiarySystemFill), in: Capsule())
        }
        .buttonStyle(.plain)
        .popover(isPresented: Binding(get: { open == part }, set: { if !$0 { open = nil } })) {
            picker(for: part)
                .environment(\.timeZone, timeZone)
                .presentationCompactAdaptation(.popover)
        }
    }

    @ViewBuilder
    private func picker(for part: DatePart) -> some View {
        switch part {
        case .date:
            DatePicker("", selection: $selection, displayedComponents: .date)
                .datePickerStyle(.graphical)
                .labelsHidden()
                .frame(width: 320)
                .padding(Space.s)
        case .time:
            DatePicker("", selection: $selection, displayedComponents: .hourAndMinute)
                .datePickerStyle(.wheel)
                .labelsHidden()
                .frame(width: 240)
                .padding(Space.s)
        }
    }
}

/// A date in a form row: the label leading, the chips trailing. `from` is kept by moving
/// the date: nothing before it can be chosen and stay.
struct FormDatePicker: View {
    let title: LocalizedStringKey
    @Binding var selection: Date
    var from: Date? = nil
    var components: DatePickerComponents = [.date, .hourAndMinute]

    var body: some View {
        LabeledContent(title) {
            DateChips(selection: $selection, components: components)
        }
        .onChange(of: selection) { keepAfterFrom() }
        .onChange(of: from) { keepAfterFrom() }
    }

    private func keepAfterFrom() {
        if let from, selection < from { selection = from }
    }
}
