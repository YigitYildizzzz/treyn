import SwiftUI

/// The legs that aren't here.
///
/// The document comes first, deliberately. A forwarded ticket gives an exact time, a real
/// carrier and a record that earns status; the same leg typed in by hand gives a mode and
/// nothing else. So the question offers the better answer before the easier one — and the
/// easier one is still right there, because a bus ticket from 2019 is not coming back.
struct GapSection: View {
    let journey: Journey
    /// Loaded by the journey screen, which only draws this section when there are some.
    let gaps: [GapDTO]
    let reload: () async -> Void

    @Environment(NotificationRouter.self) private var router

    @State private var answering: GapDTO?

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Missing legs")

            VStack(spacing: Space.m) {
                ForEach(gaps) { gap in
                    GapCard(gap: gap, window: window(for: gap)) { answering = gap }
                }
            }

            Text("We spotted these by comparing where one record ends with where the next begins. Nothing is added until you say so.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .sheet(item: $answering) { gap in
            AnswerGapView(journey: journey, gap: gap, window: window(for: gap)) {
                Task { await reload() }
            }
        }
        .onAppear(perform: answerRequested)
        .onChange(of: router.gapToAnswer) { answerRequested() }
        .onChange(of: gaps) { answerRequested() }
    }

    /// Straight to the answer when a "Forgot a leg?" notification brought the person here.
    private func answerRequested() {
        guard let wanted = router.gapToAnswer, let gap = gaps.first(where: { $0.id == wanted }) else { return }
        router.gapToAnswer = nil
        answering = gap
    }

    /// "In Rome from Aug 7, 10:35 · due in Florence by Aug 10, 10:15": the window the leg
    /// fits in, each end in its own place's time, as on the tickets either side. A hotel
    /// end gives a day, not a time: check-in hours are the hotel's, not the person's.
    private func window(for gap: GapDTO) -> String {
        func item(_ id: String) -> JourneyItem? {
            journey.items.first { $0.id.uuidString.caseInsensitiveCompare(id) == .orderedSame }
        }
        func moment(_ date: Date, _ item: JourneyItem?, arriving: Bool) -> String {
            switch item {
            case .segment(let leg)?:
                let zone = arriving ? leg.arrivalTimezone : leg.departureTimezone
                return "\(Fmt.dayMonth(date, in: zone)), \(Fmt.time(date, in: zone))"
            case .stay(let stay)?:
                return Fmt.dayMonth(date, in: stay.timezone)
            case nil:
                return Fmt.dayMonth(date)
            }
        }
        let opens = moment(gap.opensAt, item(gap.afterItemId), arriving: true)
        let closes = moment(gap.closesAt, item(gap.beforeItemId), arriving: false)
        return String(localized: "In \(gap.from.city) from \(opens) · due in \(gap.to.city) by \(closes)")
    }

}

/// "Train", "Bus": a mode as the screen says it.
private func modeName(_ value: String) -> String {
    switch value {
    case "train":  String(localized: "Train")
    case "bus":    String(localized: "Bus")
    case "ferry":  String(localized: "Ferry")
    case "flight": String(localized: "Flight")
    default:       value.capitalized
    }
}

/// "Train, about 2 hr · Bus, about 3 hr 15 min": the plausible ways, with rough times.
private func likelyOptions(_ gap: GapDTO) -> String? {
    let options = gap.likelyModes.prefix(3).compactMap { mode in
        gap.estimate(for: mode).map { String(localized: "\(modeName(mode)), about \($0)") }
    }
    return options.isEmpty ? nil : options.joined(separator: " · ")
}

private struct GapCard: View {
    let gap: GapDTO
    let window: String
    let onAnswer: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            HStack(alignment: .top, spacing: Space.m) {
                Image(systemName: "questionmark.circle")
                    .font(.system(size: 15))
                    .foregroundStyle(Palette.unverified)
                VStack(alignment: .leading, spacing: 4) {
                    Text(gap.prompt)
                        .font(Type.bodyEmphasis)
                        .foregroundStyle(Palette.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(window)
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(gap.route)
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                    if let options = likelyOptions(gap) {
                        Text(options)
                            .font(Type.caption)
                            .foregroundStyle(Palette.inkTertiary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 0)
            }

            Button(action: onAnswer) {
                Text(gap.isAhead ? "Add this leg" : "Answer this")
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
    let window: String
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

    init(journey: Journey, gap: GapDTO, window: String, onFilled: @escaping () -> Void) {
        self.journey = journey
        self.gap = gap
        self.window = window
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
            .pageBackground()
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
            Text(gap.prompt)
                .font(Type.title)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text(window)
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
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
            SectionHeader(title: gap.isAhead ? "If you've booked it" : "If you still have the ticket")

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

                if let estimate = gap.estimate(for: mode) {
                    Text("About \(estimate) by \(modeName(mode).lowercased()), worked out from the distance. Not a timetable.")
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }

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
