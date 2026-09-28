import SwiftUI

/// The three things a list can be besides a list.
///
/// Each one says what is true and what to do next. "Nothing here" with no route forward
/// is the commonest way an app loses somebody on their first day.

/// Waiting on the first load. Only shown when there is nothing to show underneath: a
/// refresh of an archive that already has records should not blank the screen.
struct LoadingNote: View {
    /// What is being waited for, said as what it is: a plans screen that reads "Fetching
    /// your archive" is describing a different screen.
    var label: LocalizedStringKey = "Fetching your archive"

    var body: some View {
        HStack(spacing: Space.s) {
            ProgressView().controlSize(.small)
            Text(label)
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, Space.l)
        .accessibilityElement(children: .combine)
    }
}

/// A failure the person can act on, with the action attached.
struct RetryNote: View {
    let message: String
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            HStack(alignment: .top, spacing: Space.s) {
                Image(systemName: "exclamationmark.circle.fill")
                    .foregroundStyle(Palette.unverified)
                Text(message)
                    .font(Type.callout)
                    .foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Button("Try again", action: retry)
                .font(Type.bodyEmphasis)
                .tint(Palette.navy)
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                .fill(Palette.unverified.opacity(0.1))
        )
    }
}

/// A genuinely empty archive.
///
/// Shows the one thing that fills it: the address to forward to. Copyable, because typing
/// twelve random characters off a screen is nobody's idea of a first impression.
struct EmptyArchiveNote: View {
    let importAddress: String?
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            Text("Your archive is empty")
                .font(Type.title)
                .foregroundStyle(Palette.ink)

            Text("Forward a booking confirmation to your own address below. We read it, show you what we found, and keep what you confirm.")
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)

            if let importAddress {
                Button {
                    UIPasteboard.general.string = importAddress
                    copied = true
                    // Reverts on its own: a confirmation that never goes away stops being
                    // a confirmation and becomes a label.
                    Task {
                        try? await Task.sleep(for: .seconds(2))
                        copied = false
                    }
                } label: {
                    HStack(spacing: Space.s) {
                        Text(importAddress)
                            .font(Type.code)
                            .foregroundStyle(Palette.ink)
                            .lineLimit(1)
                            .minimumScaleFactor(0.7)
                        Spacer(minLength: Space.s)
                        Image(systemName: copied ? "checkmark" : "doc.on.doc")
                            .foregroundStyle(copied ? Palette.forest : Palette.navy)
                    }
                    .padding(Space.m)
                    .background(
                        RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                            .fill(Palette.surface)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                            .stroke(Palette.rule, lineWidth: 1)
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Copy your import address, \(importAddress)")
                .accessibilityHint(copied ? "Copied" : "Copies the address to the clipboard")
            }

            Text("Flights, trains, buses, ferries and stays. Anything a provider sent you.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, Space.m)
        .animation(.snappy(duration: 0.2), value: copied)
    }
}
