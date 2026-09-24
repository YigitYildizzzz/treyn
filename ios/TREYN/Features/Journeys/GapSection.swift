import SwiftUI

/// The legs that aren't here.
///
/// The document comes first, deliberately. A forwarded ticket gives an exact time, a real
/// carrier and a record that earns status; the same leg typed in by hand gives a mode and
/// nothing else. So the question offers the better answer before the easier one — and the
/// easier one is still right there, because a bus ticket from 2019 is not coming back.
struct GapSection: View {
    let journey: Journey

    @Environment(Archive.self) private var archive
    @Environment(AppSession.self) private var appSession

    @State private var gaps: [GapDTO] = []
    @State private var isLoading = false
    @State private var answering: GapDTO?

    var body: some View {
        Group {
            if !gaps.isEmpty {
                VStack(alignment: .leading, spacing: Space.m) {
                    SectionHeader(title: "Missing legs")

                    VStack(spacing: Space.m) {
                        ForEach(gaps) { gap in
                            GapCard(gap: gap) { answering = gap }
                        }
                    }

                    Text("We spotted these by comparing where one record ends with where the next begins. Nothing is added until you say so.")
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .task(id: journey.id) { await load() }
        .sheet(item: $answering) { gap in
            AnswerGapView(journey: journey, gap: gap) {
                Task { await load() }
            }
        }
        .animation(.snappy(duration: 0.2), value: gaps)
    }

    private func load() async {
        guard !isLoading else { return }
        isLoading = true
        defer { isLoading = false }
        // Silent on failure: a gap nobody is told about is a feature that did not run,
        // not a broken screen. The journey itself is unaffected.
        gaps = (try? await appSession.client.gaps(journeyId: journey.id.uuidString))?.gaps ?? []
    }
}

private struct GapCard: View {
    let gap: GapDTO
    let onAnswer: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            HStack(alignment: .top, spacing: Space.m) {
                Image(systemName: "questionmark.circle")
                    .font(.system(size: 15))
                    .foregroundStyle(Palette.unverified)
                VStack(alignment: .leading, spacing: 2) {
                    Text(gap.question)
                        .font(Type.bodyEmphasis)
                        .foregroundStyle(Palette.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(gap.route)
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                }
                Spacer(minLength: 0)
            }

            Button(action: onAnswer) {
                Text("Answer this")
                    .font(Type.callout)
                    .foregroundStyle(Palette.navy)
            }
            .buttonStyle(.plain)
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                .fill(Palette.unverified.opacity(0.08))
        )
    }
}

/// Two ways to answer, in the order that produces the better archive.
private struct AnswerGapView: View {
    let journey: Journey
    let gap: GapDTO
    let onFilled: () -> Void

    @Environment(Archive.self) private var archive
    @Environment(AppSession.self) private var appSession
    @Environment(\.dismiss) private var dismiss

    @State private var mode: String
    @State private var carrier = ""
    @State private var isWorking = false
    @State private var errorMessage: String?
    @State private var addressCopied = false
    @State private var checkedAndFoundNothing = false
    @State private var arrivedButHeld = false

    init(journey: Journey, gap: GapDTO, onFilled: @escaping () -> Void) {
        self.journey = journey
        self.gap = gap
        self.onFilled = onFilled
        _mode = State(initialValue: gap.modeChoices.first ?? "train")
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Space.xl) {
                    heading
                    documentPath
                    manualPath
                    if let errorMessage {
                        Text(errorMessage)
                            .font(Type.callout)
                            .foregroundStyle(Palette.alert)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.horizontal, Space.gutter)
                .padding(.bottom, Space.xxxl)
            }
            .background(Palette.paper)
            .scrollIndicators(.hidden)
            .navigationTitle("Missing leg")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
        .interactiveDismissDisabled(isWorking)
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: Space.xs) {
            Text(gap.question)
                .font(Type.title)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text(gap.route)
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
        }
        .padding(.top, Space.s)
    }

    // MARK: The better answer

    private var documentPath: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "If you still have the ticket")

            VStack(alignment: .leading, spacing: Space.m) {
                Text("Forward it and we read the real times, the operator and the fare. A leg backed by its booking also counts towards your status; one you type in does not.")
                    .font(Type.callout)
                    .foregroundStyle(Palette.inkSecondary)
                    .fixedSize(horizontal: false, vertical: true)

                if let address = appSession.importAddress {
                    Button {
                        UIPasteboard.general.string = address
                        withAnimation { addressCopied = true }
                        Task {
                            try? await Task.sleep(for: .seconds(2))
                            withAnimation { addressCopied = false }
                        }
                    } label: {
                        HStack(spacing: Space.s) {
                            Text(address)
                                .font(Type.code)
                                .foregroundStyle(Palette.navy)
                                .lineLimit(1)
                                .minimumScaleFactor(0.7)
                            Spacer(minLength: Space.s)
                            Image(systemName: addressCopied ? "checkmark" : "doc.on.doc")
                                .foregroundStyle(addressCopied ? Palette.forest : Palette.navy)
                        }
                        .padding(Space.m)
                        .background(
                            RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                                .fill(Palette.sunken)
                        )
                    }
                    .buttonStyle(.plain)
                }

                Button(action: recheck) {
                    HStack(spacing: Space.s) {
                        if isWorking { ProgressView().controlSize(.small) }
                        Text("I've sent it — check now")
                    }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(isWorking)

                if arrivedButHeld {
                    // It came, and it is safe — just not read yet. "Nothing new" here would
                    // send somebody to forward it again, which changes nothing.
                    Text("It arrived. This month's automatic documents are used, so it's waiting on your Journeys screen until they reset — or fill in this leg below now.")
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                } else if checkedAndFoundNothing {
                    // Mail takes a moment to arrive and a moment more to read. Saying so
                    // is better than an empty result that reads as a failure.
                    Text("Nothing new yet. Mail can take a minute or two — try again shortly, or fill it in below.")
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(Space.l)
            .cardSurface()
        }
    }

    // MARK: The easier answer

    private var manualPath: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Or just tell us how")

            VStack(alignment: .leading, spacing: Space.m) {
                Picker("How you travelled", selection: $mode) {
                    ForEach(gap.modeChoices, id: \.self) { value in
                        Text(modeName(value)).tag(value)
                    }
                }
                .pickerStyle(.segmented)

                TextField("Operator (optional)", text: $carrier)
                    .textFieldStyle(.roundedBorder)

                // No time fields. Somebody answering months later does not remember when
                // the bus left, and a form that insists gets a number they made up.
                Text("We'll place it between the two records it connects. Times stay approximate — we mark them as ours, not yours.")
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
                    .fixedSize(horizontal: false, vertical: true)

                Button(action: fill) {
                    Text("Add this leg")
                }
                .buttonStyle(SecondaryButtonStyle())
                .disabled(isWorking)

                Text("Added this way it stays your own word, so it does not count towards status.")
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(Space.l)
            .cardSurface()
        }
    }

    private func modeName(_ value: String) -> String {
        switch value {
        case "train":  "Train"
        case "bus":    "Bus"
        case "ferry":  "Ferry"
        case "flight": "Flight"
        default:       value.capitalized
        }
    }

    // MARK: Actions

    /// Look for the document they just forwarded.
    ///
    /// Reloads both the archive and the pending imports: the mail may already have become
    /// a draft waiting for review, and it may already have been confirmed into the trip —
    /// in which case the gap has closed and this screen's job is done.
    private func recheck() {
        isWorking = true
        errorMessage = nil
        checkedAndFoundNothing = false
        arrivedButHeld = false
        Task {
            defer { isWorking = false }
            let before = archive.pendingImports.count
            let heldBefore = archive.heldImports.count
            await archive.load(using: appSession, force: true)

            if archive.pendingImports.count > before {
                // A draft arrived. The review screen is where it belongs, not here.
                onFilled()
                dismiss()
                return
            }

            if archive.heldImports.count > heldBefore {
                arrivedButHeld = true
                return
            }

            let stillOpen = (try? await appSession.client.gaps(
                journeyId: journey.id.uuidString))?.gaps ?? []
            if !stillOpen.contains(where: { $0.id == gap.id }) {
                onFilled()
                dismiss()
                return
            }
            checkedAndFoundNothing = true
        }
    }

    private func fill() {
        isWorking = true
        errorMessage = nil
        Task {
            defer { isWorking = false }
            do throws(APIError) {
                try await appSession.client.fillGap(
                    journeyId: journey.id.uuidString,
                    FillGapBody(
                        afterItemId: gap.afterItemId,
                        beforeItemId: gap.beforeItemId,
                        mode: mode,
                        departureLocal: nil,
                        arrivalLocal: nil,
                        carrier: carrier.trimmingCharacters(in: .whitespaces).isEmpty
                            ? nil : carrier.trimmingCharacters(in: .whitespaces),
                    ),
                )
                await archive.load(using: appSession, force: true)
                onFilled()
                dismiss()
            } catch {
                appSession.handleExpiry(error)
                // A gap that closed while this screen was open is the outcome we wanted.
                if case .unexpected(let status) = error, status == 409 {
                    onFilled()
                    dismiss()
                    return
                }
                errorMessage = error.message
            }
        }
    }
}
