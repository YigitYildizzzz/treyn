import SwiftUI

/// Sign in.
///
/// Two steps, one field each. There is no password to invent, no password to remember,
/// and no "forgot it" path to build, because the mailbox is the proof.
struct SignInView: View {
    @Environment(SignInModel.self) private var model
    @FocusState private var focus: Field?

    private enum Field { case email, code }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.l) {
                masthead

                switch model.step {
                case .email: emailStep
                case .code:  codeStep
                }

                if let message = model.errorMessage {
                    ErrorNote(message: message)
                        .transition(.opacity)
                }
            }
            .padding(.horizontal, Space.gutter)
            .padding(.top, Space.xxl)
            .padding(.bottom, Space.xl)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(Palette.paper)
        .scrollDismissesKeyboard(.interactively)
        .animation(.snappy(duration: 0.28), value: model.step)
        .animation(.snappy(duration: 0.2), value: model.errorMessage)
        .onAppear { focus = .email }
    }

    // MARK: Masthead

    private var masthead: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            Text("TREYN")
                .font(.system(.footnote, design: .serif, weight: .semibold))
                .tracking(3.4)
                .foregroundStyle(Palette.inkSecondary)

            Text("Book it anywhere.\nKeep it forever.")
                .font(Type.display)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.bottom, Space.m)
    }

    // MARK: Step one

    private var emailStep: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            Text("Your archive is tied to your email. We send a code, you type it in. No password to make up.")
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)

            TextField(
                "",
                text: Binding(get: { model.email }, set: { model.email = $0 }),
                // Styled explicitly: a plain placeholder takes the accent colour while the
                // field has focus, and blue text in an empty field reads as already typed.
                prompt: Text("you@example.com").foregroundStyle(Palette.inkTertiary),
            )
            .textFieldStyle(.plain)
            .font(Type.body)
            .textContentType(.emailAddress)
            .keyboardType(.emailAddress)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.go)
            .focused($focus, equals: .email)
            .onSubmit { send() }
            .padding(Space.m)
            .background(Palette.surface, in: RoundedRectangle(cornerRadius: Radius.medium, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                    .stroke(Palette.rule, lineWidth: 1)
            )

            Button(action: send) {
                HStack(spacing: Space.s) {
                    if model.isWorking { ProgressView().controlSize(.small).tint(.white) }
                    Text(model.isWorking ? "Sending" : "Send me a code")
                }
            }
            .buttonStyle(PrimaryButtonStyle())
            .opacity(model.canSendEmail ? 1 : 0.45)
            .disabled(!model.canSendEmail)
        }
    }

    // MARK: Step two

    private var codeStep: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Check your inbox")
                    .font(Type.title)
                    .foregroundStyle(Palette.ink)
                Text("We sent a six digit code to \(model.email). It works once and expires in fifteen minutes.")
                    .font(Type.callout)
                    .foregroundStyle(Palette.inkSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            TextField(
                "",
                text: Binding(
                    get: { model.code },
                    set: { model.code = String($0.filter(\.isNumber).prefix(6)) },
                ),
                prompt: Text("000000").foregroundStyle(Palette.inkTertiary),
            )
            .textFieldStyle(.plain)
            .font(.system(.title2, design: .monospaced, weight: .medium))
            .tracking(8)
            .keyboardType(.numberPad)
            .textContentType(.oneTimeCode)
            .focused($focus, equals: .code)
            .padding(Space.m)
            .background(Palette.surface, in: RoundedRectangle(cornerRadius: Radius.medium, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                    .stroke(Palette.rule, lineWidth: 1)
            )
            // Typing the last digit submits: nobody wants to reach for a button after the
            // code is already complete.
            .onChange(of: model.code) { _, new in
                if new.count == 6 { verify() }
            }

            Button(action: verify) {
                HStack(spacing: Space.s) {
                    if model.isWorking { ProgressView().controlSize(.small).tint(.white) }
                    Text(model.isWorking ? "Checking" : "Sign in")
                }
            }
            .buttonStyle(PrimaryButtonStyle())
            .opacity(model.canVerify ? 1 : 0.45)
            .disabled(!model.canVerify)

            HStack(spacing: Space.m) {
                Button("Use a different address") { model.backToEmail() }
                Spacer()
                Button(model.resendLabel) { send() }
                    .disabled(!model.canResend)
            }
            .font(Type.caption)
            .tint(Palette.navy)
        }
        .onAppear { focus = .code }
    }

    private func send() { Task { await model.sendCode() } }
    private func verify() { Task { await model.verifyCode() } }
}

/// A failure the person can read and act on. Never a status code.
private struct ErrorNote: View {
    let message: String

    var body: some View {
        HStack(alignment: .top, spacing: Space.s) {
            Image(systemName: "exclamationmark.circle.fill")
                .foregroundStyle(Palette.unverified)
            Text(message)
                .font(Type.caption)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(Space.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.unverified.opacity(0.1), in: RoundedRectangle(cornerRadius: Radius.medium, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

#Preview {
    SignInView().environment(SignInModel(onSignedIn: { _ in }))
}
