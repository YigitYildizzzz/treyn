import SwiftUI

/// First and last name, for the membership card.
///
/// Asked right after the first sign-in, and again from Account. Two fields because that is
/// how people expect to be asked; one line on the server, because names do not split the
/// same way everywhere and the card prints the whole line anyway.
///
/// After the first sign-in it also carries the one tick the app will not open without:
/// the Terms of Use and the Privacy Policy, read and accepted. Small, under the fields,
/// with both documents a tap away — asked once, not argued with.
struct NameForm: View {
    /// The name already on the account, split back into the two fields for editing.
    var current: String?
    var actionTitle: LocalizedStringKey
    /// Shows the acceptance tick and holds the button until it is set.
    var requireTerms = false
    /// The invitation field, under the tick. Not for somebody back only to accept new terms.
    var offersInvite = true
    var onSaved: (String) -> Void

    @Environment(AppSession.self) private var appSession
    @State private var first = ""
    @State private var last = ""
    @State private var saving = false
    @State private var message: String?
    @State private var agreed = false
    /// The invitation a friend sent, if there is one. Asked here because it only counts
    /// before the first trip is archived, and this is the one screen everybody passes
    /// before that.
    @State private var showingInvite = false
    @State private var invite = ""
    @State private var inviteAdded = false
    @FocusState private var focus: Field?

    private enum Field { case first, last, invite }

    private var name: String {
        [first, last]
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: " ")
    }

    /// A first name is enough; the server refuses past sixty characters, so the button does.
    private var canSave: Bool {
        !first.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && name.count <= 60 && !saving
            && (agreed || !requireTerms)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            field("First name", text: $first, content: .givenName, equals: .first)
                .submitLabel(.next)
                .onSubmit { focus = .last }
            field("Last name", text: $last, content: .familyName, equals: .last)
                .submitLabel(.done)
                .onSubmit { Task { await save() } }

            if requireTerms { termsTick }
            if requireTerms && offersInvite { inviteField }

            if let message {
                Text(message)
                    .font(Type.caption)
                    .foregroundStyle(Palette.alert)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Button {
                Task { await save() }
            } label: {
                HStack(spacing: Space.s) {
                    if saving { ProgressView().controlSize(.small).tint(.white) }
                    Text(actionTitle)
                }
            }
            .buttonStyle(PrimaryButtonStyle())
            .opacity(canSave || saving ? 1 : 0.45)
            .disabled(!canSave)
        }
        .onAppear {
            guard first.isEmpty, last.isEmpty else { return }
            if let current, !current.isEmpty {
                // "Mehmet Ali Yıldız": the last word is the surname, the rest given names.
                if let space = current.lastIndex(of: " ") {
                    first = String(current[..<space])
                    last = String(current[current.index(after: space)...])
                } else {
                    first = current
                }
            } else {
                focus = .first
            }
        }
    }

    /// The circle toggles; the two names inside the sentence open the documents. Kept
    /// apart because a link inside a button never gets its tap.
    private var termsTick: some View {
        HStack(alignment: .top, spacing: Space.s) {
            Button { agreed.toggle() } label: {
                Image(systemName: agreed ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 20, weight: .regular))
                    .foregroundStyle(agreed ? Palette.navy : Palette.inkTertiary)
                    .frame(width: 30, height: 30)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("I have read and accept the Terms of Use and the Privacy Policy")
            .accessibilityAddTraits(agreed ? .isSelected : [])

            Text("I have read and accept the [Terms of Use](https://www.treyn.app/terms) and the [Privacy Policy](https://www.treyn.app/privacy), including how my forwarded bookings are stored and read.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkSecondary)
                .tint(Palette.navy)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 6)
        }
    }

    @ViewBuilder
    private var inviteField: some View {
        if showingInvite {
            TextField("", text: $invite, prompt: Text("Invite code").foregroundStyle(Palette.inkTertiary))
                .textFieldStyle(.plain)
                .font(Type.body.monospaced())
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .focused($focus, equals: .invite)
                .padding(Space.m)
                .background(Palette.surface, in: RoundedRectangle(cornerRadius: Radius.medium, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                        .stroke(Palette.rule, lineWidth: 1)
                )
                .disabled(inviteAdded)
        } else {
            Button("Got an invite code?") {
                showingInvite = true
                focus = .invite
            }
            .font(Type.callout)
            .tint(Palette.navy)
        }
    }

    private func field(
        _ title: LocalizedStringKey,
        text: Binding<String>,
        content: UITextContentType,
        equals: Field,
    ) -> some View {
        TextField("", text: text, prompt: Text(title).foregroundStyle(Palette.inkTertiary))
            .textFieldStyle(.plain)
            .font(Type.body)
            .textContentType(content)
            .textInputAutocapitalization(.words)
            .autocorrectionDisabled()
            .focused($focus, equals: equals)
            .padding(Space.m)
            .background(Palette.surface, in: RoundedRectangle(cornerRadius: Radius.medium, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                    .stroke(Palette.rule, lineWidth: 1)
            )
    }

    private func save() async {
        guard canSave else { return }
        saving = true
        message = nil
        defer { saving = false }
        do throws(APIError) {
            // Acceptance first: if the name then fails, the person retries the name, not a
            // question they already answered.
            if requireTerms, appSession.session?.termsAccepted != true {
                try await appSession.client.acceptTerms()
                appSession.markTermsAccepted()
            }
            // Before the name: a code that is refused is said here, where it can be fixed
            // or cleared, rather than lost behind the next screen.
            let code = invite.filter { !$0.isWhitespace }.uppercased()
            if requireTerms, !code.isEmpty, !inviteAdded {
                let result = try await appSession.client.claimInvite(code: code)
                guard result.attached || result.reason == "already_referred" else {
                    message = result.refusal
                    return
                }
                inviteAdded = true
            }
            let saved = try await appSession.client.setDisplayName(name)
            appSession.updateDisplayName(saved.displayName)
            onSaved(saved.displayName)
        } catch {
            appSession.handleExpiry(error)
            message = error.message
        }
    }
}
