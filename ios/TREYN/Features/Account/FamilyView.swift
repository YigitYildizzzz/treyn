import SwiftUI

/// Family sharing: 777 for up to five more people.
///
/// Three screens in one, chosen by where the person stands: the owner's (who is in, who is
/// invited, a way to invite), a member's (whose family, a way out), and everybody else's
/// (a code to enter). Every one of them says the same two things plainly, because they are
/// what somebody deciding whether to join needs to know: archives stay private, and the
/// documents a month are one allowance for everyone.
struct FamilyView: View {
    var onChanged: () -> Void = {}

    @Environment(AppSession.self) private var appSession
    @State private var family: FamilyDTO?
    @State private var loadError: String?
    @State private var code = ""
    @State private var busy = false
    @State private var message: String?
    @State private var memberToRemove: FamilyMemberDTO?
    @State private var showingLeave = false
    @State private var showingPlans = false
    @FocusState private var codeFocused: Bool

    init(family: FamilyDTO?, onChanged: @escaping () -> Void = {}) {
        _family = State(initialValue: family)
        self.onChanged = onChanged
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.xl) {
                Text("Family")
                    .font(Type.display)
                    .foregroundStyle(Palette.ink)
                    .treynDisplayTracking()

                if let family {
                    if family.isMember {
                        memberContent(family)
                    } else if family.isOwner {
                        ownerContent(family)
                    } else {
                        joinContent
                    }
                } else if let loadError {
                    RetryNote(message: loadError) { Task { await refresh() } }
                } else {
                    LoadingNote(label: "Loading your family")
                }
            }
            .padding(.horizontal, Space.gutter)
            .padding(.bottom, Space.xxxl)
        }
        .pageBackground()
        .scrollIndicators(.hidden)
        .navigationBarTitleDisplayMode(.inline)
        .task { await refresh() }
        .refreshable { await Task { await refresh() }.value }
        .confirmationDialog(
            "Remove \(memberToRemove?.presentedName ?? "")?",
            isPresented: Binding(get: { memberToRemove != nil }, set: { if !$0 { memberToRemove = nil } }),
            titleVisibility: .visible,
            presenting: memberToRemove,
        ) { member in
            Button("Remove from family", role: .destructive) {
                Task { await perform { () async throws(APIError) in try await appSession.client.removeFamilyMember(id: member.id) } }
            }
        } message: { _ in
            Text("They go back to their own plan. Their archive stays theirs.")
        }
        .confirmationDialog(
            "Leave the family?",
            isPresented: $showingLeave,
            titleVisibility: .visible,
        ) {
            Button("Leave", role: .destructive) {
                Task { await perform { () async throws(APIError) in try await appSession.client.leaveFamily() } }
            }
        } message: {
            Text("You go back to your own plan. Your archive stays exactly as it is.")
        }
        .sheet(isPresented: $showingPlans, onDismiss: { Task { await refresh(); onChanged() } }) {
            PlansView()
        }
    }

    // MARK: Owner

    @ViewBuilder
    private func ownerContent(_ family: FamilyDTO) -> some View {
        Text("Share 777 with up to \(family.seats) people. Everyone keeps a private archive: you see who's in your family, never where they've been. Automatic documents are one allowance for everybody.")
            .font(Type.callout)
            .foregroundStyle(Palette.inkSecondary)
            .fixedSize(horizontal: false, vertical: true)

        if !family.active {
            VStack(alignment: .leading, spacing: Space.m) {
                Text("Your 777 has ended, so your family is back on their own plans. Renew it and they're on 777 again.")
                    .font(Type.bodyEmphasis)
                    .foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Button("See plans") { showingPlans = true }
                    .buttonStyle(SecondaryButtonStyle())
            }
            .padding(Space.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .cardSurface()
        }

        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "People")
            VStack(spacing: 0) {
                if family.members.isEmpty {
                    Text("Nobody yet. Send an invitation and they'll appear here when they join.")
                        .font(Type.callout)
                        .foregroundStyle(Palette.inkTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(Space.l)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                ForEach(Array(family.members.enumerated()), id: \.element.id) { index, member in
                    if index > 0 { Hairline(inset: Space.l) }
                    HStack(spacing: Space.m) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(member.presentedName)
                                .font(Type.callout)
                                .foregroundStyle(Palette.ink)
                            Text("\(member.email) · joined \(Fmt.dayMonth(member.joinedAt))")
                                .font(Type.caption)
                                .foregroundStyle(Palette.inkTertiary)
                                .lineLimit(1)
                                .minimumScaleFactor(0.8)
                        }
                        Spacer(minLength: Space.s)
                        Button("Remove") { memberToRemove = member }
                            .font(Type.caption)
                            .foregroundStyle(Palette.alert)
                            .disabled(busy)
                    }
                    .padding(Space.l)
                }
            }
            .cardSurface()
        }

        if !family.invites.isEmpty {
            VStack(alignment: .leading, spacing: Space.m) {
                SectionHeader(title: "Waiting to join")
                VStack(spacing: 0) {
                    ForEach(Array(family.invites.enumerated()), id: \.element.id) { index, invite in
                        if index > 0 { Hairline(inset: Space.l) }
                        inviteRow(invite)
                    }
                }
                .cardSurface()
            }
        }

        VStack(alignment: .leading, spacing: Space.s) {
            Button {
                Task { await invite() }
            } label: {
                HStack(spacing: Space.s) {
                    if busy { ProgressView().controlSize(.small).tint(.white) }
                    Text("Invite someone")
                }
            }
            .buttonStyle(PrimaryButtonStyle())
            .opacity(canInvite(family) ? 1 : 0.45)
            .disabled(!canInvite(family) || busy)

            Text(seatsLine(family))
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
            refusal
        }
    }

    /// What went wrong, right under the button that was pressed — not at the foot of the
    /// screen, where the keyboard would be covering it.
    @ViewBuilder
    private var refusal: some View {
        if let message {
            Text(message)
                .font(Type.caption)
                .foregroundStyle(Palette.alert)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isStaticText)
        }
    }

    private func canInvite(_ family: FamilyDTO) -> Bool {
        family.canInvite && family.seatsLeft > 0
    }

    private func seatsLine(_ family: FamilyDTO) -> String {
        let left = family.seatsLeft == 0
            ? String(localized: "Every seat is taken.")
            : String(localized: "\(family.seatsLeft) of \(family.seats) seats free.")
        return left + " " + String(localized: "An invitation works once and expires after a week. It holds a seat until it's used or withdrawn.")
    }

    private func inviteRow(_ invite: FamilyInviteDTO) -> some View {
        HStack(spacing: Space.m) {
            VStack(alignment: .leading, spacing: 2) {
                Text(invite.displayCode)
                    .font(.system(.title3, design: .monospaced, weight: .semibold))
                    .foregroundStyle(Palette.navy)
                    .textSelection(.enabled)
                Text("Expires \(Fmt.dayMonth(invite.expiresAt))")
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
            }
            Spacer(minLength: Space.s)
            ShareLink(
                item: shareText(invite),
                subject: Text("Join my family on TREYN"),
            ) {
                Label("Send", systemImage: "square.and.arrow.up")
                    .font(Type.callout)
            }
            .tint(Palette.navy)
            Button {
                Task { await perform { () async throws(APIError) in try await appSession.client.cancelFamilyInvite(code: invite.code) } }
            } label: {
                Image(systemName: "xmark.circle")
                    .font(.system(size: 17))
                    .foregroundStyle(Palette.inkTertiary)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Withdraw invitation \(invite.displayCode)")
            .disabled(busy)
        }
        .padding(Space.l)
    }

    private func shareText(_ invite: FamilyInviteDTO) -> String {
        String(localized: "Join my family on TREYN and you'll have 777 too. Open TREYN, go to Account, then Family, and enter \(invite.displayCode). It works once, until \(Fmt.dayMonth(invite.expiresAt)).")
    }

    // MARK: Member

    @ViewBuilder
    private func memberContent(_ family: FamilyDTO) -> some View {
        let owner = family.owner?.presentedName ?? String(localized: "the owner")
        VStack(alignment: .leading, spacing: Space.s) {
            Text(family.active
                 ? "You're on 777 through \(owner)'s family."
                 : "\(owner)'s 777 has ended, so you're on your own plan for now.")
                .font(Type.bodyEmphasis)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            if let email = family.owner?.email {
                Text(email)
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
            }
            if !family.active {
                Text("You'll be on 777 again as soon as they renew.")
                    .font(Type.callout)
                    .foregroundStyle(Palette.inkSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface()

        Text("Your archive is yours alone. \(owner) can see that you're in the family, never your trips. Automatic documents come out of one allowance for the whole family.")
            .font(Type.callout)
            .foregroundStyle(Palette.inkSecondary)
            .fixedSize(horizontal: false, vertical: true)

        Button("Leave family") { showingLeave = true }
            .font(Type.callout)
            .foregroundStyle(Palette.alert)
            .disabled(busy)
        refusal
    }

    // MARK: Joining

    private var normalisedCode: String {
        code.uppercased().filter { $0.isLetter || $0.isNumber }
    }

    @ViewBuilder
    private var joinContent: some View {
        Text("Somebody on 777 can share it with you. Enter the code they sent. Your archive stays private: they'll see that you're in their family, never your trips.")
            .font(Type.callout)
            .foregroundStyle(Palette.inkSecondary)
            .fixedSize(horizontal: false, vertical: true)

        VStack(alignment: .leading, spacing: Space.m) {
            TextField(
                "",
                text: Binding(
                    get: { code },
                    set: { code = String($0.uppercased().prefix(12)) },
                ),
                prompt: Text("K7Q2 M9XD").foregroundStyle(Palette.inkTertiary),
            )
            .textFieldStyle(.plain)
            .font(.system(.title2, design: .monospaced, weight: .medium))
            .tracking(4)
            .textInputAutocapitalization(.characters)
            .autocorrectionDisabled()
            .padding(Space.m)
            .background(Palette.surface, in: RoundedRectangle(cornerRadius: Radius.medium, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                    .stroke(Palette.rule, lineWidth: 1)
            )
            .accessibilityLabel("Invitation code")
            .focused($codeFocused)
            .submitLabel(.join)
            .onSubmit {
                if normalisedCode.count == 8 { Task { await join() } }
            }

            Button {
                Task { await join() }
            } label: {
                HStack(spacing: Space.s) {
                    if busy { ProgressView().controlSize(.small).tint(.white) }
                    Text(busy ? "Joining" : "Join family")
                }
            }
            .buttonStyle(PrimaryButtonStyle())
            .opacity(normalisedCode.count == 8 ? 1 : 0.45)
            .disabled(normalisedCode.count != 8 || busy)

            refusal
        }

        VStack(alignment: .leading, spacing: Space.m) {
            Text("Want to share your own? Family sharing comes with 777: up to five people, one allowance.")
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)
            Button("See plans") { showingPlans = true }
                .buttonStyle(SecondaryButtonStyle())
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface()
    }

    // MARK: Actions

    private func refresh() async {
        do throws(APIError) {
            family = try await appSession.client.family()
            loadError = nil
        } catch {
            appSession.handleExpiry(error)
            if family == nil { loadError = error.message }
        }
    }

    private func invite() async {
        busy = true
        message = nil
        defer { busy = false }
        do throws(APIError) {
            switch try await appSession.client.createFamilyInvite() {
            case .done: await refresh()
            case .refused(let reason): message = FamilyRefusal.message(reason)
            }
        } catch {
            appSession.handleExpiry(error)
            message = error.message
        }
    }

    private func join() async {
        codeFocused = false
        busy = true
        message = nil
        defer { busy = false }
        do throws(APIError) {
            switch try await appSession.client.joinFamily(code: normalisedCode) {
            case .done(let joined):
                family = joined
                code = ""
                // The plan changed: 777 unlocks things on every other screen.
                onChanged()
            case .refused(let reason):
                message = FamilyRefusal.message(reason)
            }
        } catch {
            appSession.handleExpiry(error)
            message = error.message
        }
    }

    /// Run a change, then show the family as the server now has it.
    private func perform(_ change: () async throws(APIError) -> Void) async {
        busy = true
        message = nil
        defer { busy = false }
        do throws(APIError) {
            try await change()
            await refresh()
            onChanged()
        } catch {
            appSession.handleExpiry(error)
            message = error.message
        }
    }
}
