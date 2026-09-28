import SwiftUI

/// Invitations, as they actually stand.
///
/// This screen used to promise "you both get a month of Plus" over a made-up code. It now
/// shows the real code, the real count and the rule the server will actually apply,
/// because a rewards screen that overstates the deal is worse than none: the person finds
/// out it was wrong at the moment they expected to be paid.
struct InviteSection: View {
    @Environment(AppSession.self) private var appSession

    @State private var summary: ReferralSummary?
    @State private var errorMessage: String?
    @State private var isLoading = false
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Invite")

            VStack(alignment: .leading, spacing: Space.m) {
                if let summary {
                    loaded(summary)
                } else if let errorMessage {
                    RetryNote(message: errorMessage) { Task { await load(force: true) } }
                } else {
                    LoadingNote(label: "Loading your invitations")
                }
            }
            .padding(Space.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .cardSurface()
        }
        .task { await load() }
        .animation(.snappy(duration: 0.2), value: summary?.qualified)
    }

    // MARK: Loaded

    @ViewBuilder
    private func loaded(_ summary: ReferralSummary) -> some View {
        Text("Invite a friend")
            .font(Type.section)
            .foregroundStyle(Palette.ink)

        Text(summary.rules.qualifies)
            .font(Type.callout)
            .foregroundStyle(Palette.inkSecondary)
            .fixedSize(horizontal: false, vertical: true)

        ProgressLadder(
            have: summary.towardsNext.have,
            need: summary.towardsNext.need,
        )

        Text(progressLine(summary))
            .font(Type.caption)
            .foregroundStyle(Palette.inkTertiary)
            .fixedSize(horizontal: false, vertical: true)

        HStack(spacing: Space.s) {
            Button {
                UIPasteboard.general.string = summary.shareURL?.absoluteString ?? summary.code
                copied = true
                Task {
                    try? await Task.sleep(for: .seconds(2))
                    copied = false
                }
            } label: {
                HStack(spacing: Space.s) {
                    Text(summary.code)
                        .font(Type.code)
                        .foregroundStyle(Palette.navy)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                    Spacer(minLength: 0)
                    Image(systemName: copied ? "checkmark" : "doc.on.doc")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(copied ? Palette.forest : Palette.navy)
                }
                .padding(.horizontal, Space.m)
                .padding(.vertical, Space.s)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                        .fill(Palette.sunken)
                )
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Copy your invite link")
            .accessibilityHint(copied ? "Copied" : "Copies the link to the clipboard")

            if let url = summary.shareURL {
                ShareLink(item: url) {
                    Image(systemName: "square.and.arrow.up")
                        .font(.system(size: 15, weight: .semibold))
                        .frame(width: 42, height: 38)
                        .foregroundStyle(Palette.paper)
                        .background(
                            RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                                .fill(Palette.navy)
                        )
                }
                .buttonStyle(Pressable())
                .accessibilityLabel("Share your invite link")
            }
        }

        if summary.pending > 0 {
            // Named rather than hidden: somebody who invited four friends and sees nothing
            // assumes the feature is broken. It is not — they have not travelled yet.
            Text(pendingLine(summary.pending))
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func progressLine(_ summary: ReferralSummary) -> String {
        let need = summary.rules.referralsPerFreeMonth
        if summary.monthsEarned > 0 {
            let months = summary.monthsEarned == 1
                ? "1 month of Plus"
                : "\(summary.monthsEarned) months of Plus"
            return "\(months) earned. \(need - summary.towardsNext.have) more friends for the next one."
        }
        let left = need - summary.towardsNext.have
        return left == need
            ? "\(need) friends who archive a real trip earns you a free month of Plus."
            : "\(left) more to go for a free month of Plus."
    }

    private func pendingLine(_ pending: Int) -> String {
        pending == 1
            ? "1 friend has joined but has not archived a trip yet."
            : "\(pending) friends have joined but have not archived a trip yet."
    }

    // MARK: Loading

    private func load(force: Bool = false) async {
        guard force || (summary == nil && !isLoading) else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            summary = try await appSession.client.referralSummary()
        } catch {
            appSession.handleExpiry(error)
            errorMessage = error.message
        }
    }
}

/// Three marks, filled as friends qualify.
///
/// Drawn rather than written because the whole point is that the target is reachable: a
/// person can see at a glance that it is three, not thirty.
private struct ProgressLadder: View {
    let have: Int
    let need: Int

    var body: some View {
        HStack(spacing: Space.s) {
            ForEach(0..<max(need, 1), id: \.self) { index in
                Capsule()
                    .fill(index < have ? Palette.navy : Palette.rule)
                    .frame(height: 5)
            }
        }
        .accessibilityElement()
        .accessibilityLabel("\(have) of \(need) friends towards a free month")
    }
}
