import SwiftUI

/// What we read, before it is yours.
///
/// The whole product rests on this screen. Nothing enters the archive until the person
/// has seen it, which is why the uncertain fields are marked rather than smoothed over:
/// a parser that quietly guesses is indistinguishable from one that is right, until the
/// day somebody misses a flight.
struct ReviewDraftView: View {
    let job: ImportJobDTO

    @Environment(Archive.self) private var archive
    @Environment(AppSession.self) private var appSession
    @Environment(\.dismiss) private var dismiss

    @State private var isConfirming = false
    @State private var errorMessage: String?
    /// What the person filled in for times the document left out, by record.
    @State private var edits: [String: DraftEdit] = [:]
    @State private var askingToDiscard = false
    @State private var isDiscarding = false

    private var canConfirm: Bool {
        !isConfirming && !isDiscarding && !job.records.isEmpty
            && job.records.allSatisfy { DraftEdit.isComplete($0, edits[$0.id]) }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.l) {
                heading

                ForEach(job.records) { record in
                    DraftRecordCard(record: record, edit: binding(for: record))
                }

                if job.records.isEmpty {
                    Text("We could not find a booking in this document. Nothing was added to your archive.")
                        .font(Type.callout)
                        .foregroundStyle(Palette.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }

                // The price is confirmed with everything else, not quietly stored. It is
                // the figure that will still be sitting in the archive in five years, so
                // it gets looked at once now.
                if let total = job.total, let readable = total.readable {
                    HStack(alignment: .firstTextBaseline, spacing: Space.m) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("What it cost")
                                .font(Type.caption)
                                .foregroundStyle(Palette.inkTertiary)
                            Text(readable)
                                .font(Type.figure)
                                .foregroundStyle(Palette.ink)
                            Text("Paid \(total.purchaseDate)")
                                .font(Type.caption)
                                .foregroundStyle(Palette.inkSecondary)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(Space.l)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                            .fill(Palette.surface)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                            .stroke(Palette.rule, lineWidth: 1)
                    )
                }

                if job.draft?.containsInstructionLikeText == true {
                    InstructionWarning()
                }

                if let errorMessage {
                    RetryNote(message: errorMessage) { confirm() }
                }

                actions
            }
            .padding(.horizontal, Space.gutter)
            .padding(.bottom, Space.xxxl)
        }
        .pageBackground()
        .scrollIndicators(.hidden)
        .navigationTitle("Check this over")
        .navigationBarTitleDisplayMode(.inline)
        .animation(.snappy(duration: 0.2), value: errorMessage)
        .onAppear(perform: estimate)
        .confirmationDialog(
            "Don't add this booking?",
            isPresented: $askingToDiscard,
            titleVisibility: .visible,
        ) {
            Button("Don't add it", role: .destructive, action: discard)
        } message: {
            Text("It leaves the list for good. Nothing from it is kept in your archive.")
        }
    }

    private func binding(for record: DraftRecordDTO) -> Binding<DraftEdit> {
        Binding(
            get: { edits[record.id] ?? DraftEdit() },
            set: { edits[record.id] = $0 },
        )
    }

    /// Our estimate for each time the document left out, ready to be corrected. Kept as an
    /// estimate, "≈", for as long as nobody touches it.
    private func estimate() {
        for record in job.records where edits[record.id] == nil {
            edits[record.id] = DraftEdit.estimating(record)
        }
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: Space.xs) {
            Text("Here is what we read")
                .font(Type.title)
                .foregroundStyle(Palette.ink)

            Text(subtitle)
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, Space.s)
    }

    private var subtitle: String {
        let uncertain = job.records.reduce(0) { $0 + $1.uncertain.count }
        if uncertain > 0 {
            return "Check the amber fields. We flag anything we were not certain about instead of guessing."
        }
        return "Nothing enters your archive until you say so."
    }

    private var actions: some View {
        VStack(spacing: Space.m) {
            Button(action: confirm) {
                HStack(spacing: Space.s) {
                    if isConfirming { ProgressView().controlSize(.small).tint(.white) }
                    Text(isConfirming ? "Adding" : "Add to my archive")
                }
            }
            .buttonStyle(PrimaryButtonStyle())
            .opacity(canConfirm ? 1 : 0.45)
            .disabled(!canConfirm)

            Button("Don't add this") { askingToDiscard = true }
                .font(Type.callout)
                .tint(Palette.alert)
                .disabled(isConfirming || isDiscarding)

            // Editing and deleting a filed record are promised on the website and are
            // genuinely coming, but they are not built yet. Saying so here would be a
            // promise the next screen cannot keep, so this says what is true today.
            Text("We keep what you confirm, and nothing else.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
        }
        .padding(.top, Space.s)
    }

    private func discard() {
        isDiscarding = true
        errorMessage = nil
        Task {
            let failure = await archive.discard(job, using: appSession)
            isDiscarding = false
            if let failure { errorMessage = failure } else { dismiss() }
        }
    }

    private func confirm() {
        isConfirming = true
        errorMessage = nil
        Task {
            let failure = await archive.confirm(job, filling: edits, using: appSession)
            isConfirming = false
            if let failure {
                errorMessage = failure
            } else {
                dismiss()
            }
        }
    }
}

/// One record, with every field the document supplied and a mark on the ones we doubted.
private struct DraftRecordCard: View {
    let record: DraftRecordDTO
    @Binding var edit: DraftEdit
    /// Which half of each missing time is being picked.
    @State private var opened: [String: DatePart] = [:]

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            HStack(spacing: Space.s) {
                Image(systemName: record.isStay ? "bed.double.fill" : symbol)
                    .foregroundStyle(Palette.navy)
                VStack(alignment: .leading, spacing: 1) {
                    Text(record.readableHeadline)
                        .font(Type.bodyEmphasis)
                        .foregroundStyle(Palette.ink)
                    if let subhead = record.subhead, !subhead.isEmpty {
                        Text(subhead)
                            .font(Type.caption)
                            .foregroundStyle(Palette.inkSecondary)
                    }
                }
            }

            Divider().overlay(Palette.rule)

            VStack(spacing: Space.s) {
                if record.isStay {
                    if record.missing.contains("property") { nameRow }
                    timeRow("Check in", field: "check_in", printed: record.readableCheckIn)
                    timeRow("Check out", field: "check_out", printed: record.readableCheckOut)
                    placeRow("Place", field: "city", airports: false,
                             printed: record.readableDestination ?? record.readableOrigin,
                             uncertain: record.uncertain.contains("destination_city"))
                } else {
                    placeRow("From", field: "origin", airports: record.mode == "flight",
                             printed: record.readableOrigin, uncertain: record.uncertain.contains("origin_city"))
                    placeRow("To", field: "destination", airports: record.mode == "flight",
                             printed: record.readableDestination, uncertain: record.uncertain.contains("destination_city"))
                    timeRow("Departs", field: "departure_local", printed: record.readableDeparture)
                    timeRow("Arrives", field: "arrival_local", printed: record.readableArrival)
                }
            }

            if let line = record.classLine {
                // Shown before confirming, not after. A class you were never shown is one
                // you cannot check, and this screen's whole job is that nothing enters the
                // archive unseen.
                Text(line)
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let missing = record.missingSentence {
                VStack(alignment: .leading, spacing: 2) {
                    Text(missing)
                        .foregroundStyle(Palette.unverified)
                    if let missingHelp {
                        Text(missingHelp)
                            .foregroundStyle(Palette.inkSecondary)
                    }
                }
                .font(Type.caption)
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                .fill(Palette.surface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                .stroke(Palette.rule, lineWidth: 1)
        )
    }

    /// What to do about what is missing, or nothing once the person has filled it all.
    private var missingHelp: LocalizedStringKey? {
        if !record.missing.allSatisfy(DraftEdit.fillable.contains) {
            return "This one can't be added as it is. You can leave it out."
        }
        if !edit.mustSet.isDisjoint(with: DraftEdit.places) {
            return "Choose where it is to add this booking."
        }
        if !edit.mustSet.isEmpty {
            return "Set it from your booking to add it."
        }
        if !edit.estimated.isEmpty {
            return "We put in an estimate (≈). Set it from your ticket if you know it."
        }
        return nil
    }

    /// The hotel's name, when the document did not print one the reader could find.
    private var nameRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: Space.m) {
            Text("Hotel")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .frame(width: 74, alignment: .leading)
            TextField("", text: Binding(
                get: { edit.values["property"] ?? "" },
                set: { value in
                    edit.values["property"] = value
                    if value.trimmingCharacters(in: .whitespaces).isEmpty {
                        edit.mustSet.insert("property")
                    } else {
                        edit.mustSet.remove("property")
                    }
                },
            ), prompt: Text("Its name, as on the booking").foregroundStyle(Palette.inkTertiary))
                .font(Type.body)
                .textInputAutocapitalization(.words)
        }
    }

    /// A place as the document printed it, or — when it printed none — a row that opens the
    /// place list: towns without an airport included, or the name as typed.
    @ViewBuilder
    private func placeRow(
        _ label: LocalizedStringKey, field: String, airports: Bool, printed: String?, uncertain: Bool,
    ) -> some View {
        if record.missing.contains(field) {
            NavigationLink {
                PlacePickerView(title: String(localized: "Where"), airports: airports, selection: Binding(
                    get: { edit.values[field].map { PickedPlace(city: $0, code: edit.values["\(field)_code"]) } },
                    set: { picked in
                        edit.values[field] = picked?.city
                        edit.values["\(field)_code"] = picked?.code
                        if picked == nil { edit.mustSet.insert(field) } else { edit.mustSet.remove(field) }
                    },
                ))
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: Space.m) {
                    Text(label)
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkTertiary)
                        .frame(width: 74, alignment: .leading)
                    Text(edit.values[field] ?? String(localized: "Choose"))
                        .font(Type.body)
                        .foregroundStyle(edit.values[field] == nil ? Palette.navy : Palette.ink)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Palette.inkTertiary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        } else {
            FieldRow(label: label, value: printed, uncertain: uncertain)
        }
    }

    /// A time as the document printed it, or — when it printed none — a picker holding our
    /// estimate, in the ticket's own wall time.
    @ViewBuilder
    private func timeRow(_ label: LocalizedStringKey, field: String, printed: String?) -> some View {
        if record.missing.contains(field) {
            VStack(alignment: .leading, spacing: Space.s) {
                HStack(alignment: .center, spacing: Space.m) {
                    Text(label)
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkTertiary)
                        .frame(width: 74, alignment: .leading)
                    DateChips(
                        selection: wallTime(field),
                        components: record.isStay ? [.date] : [.date, .hourAndMinute],
                        open: Binding(get: { opened[field] }, set: { opened[field] = $0 }),
                    )
                    if edit.estimated.contains(field) {
                        Text("≈")
                            .font(Type.bodyEmphasis)
                            .foregroundStyle(Palette.unverified)
                            .accessibilityLabel("Estimate")
                    }
                    Spacer(minLength: 0)
                }
                DateChips.picker(for: opened[field], selection: wallTime(field))
            }
            // The ticket's own wall time: no zone, so nothing moves it.
            .environment(\.timeZone, DraftEdit.wallClock)
        } else {
            FieldRow(label: label, value: printed, uncertain: record.uncertain.contains(field))
        }
    }

    private func wallTime(_ field: String) -> Binding<Date> {
        Binding(
            get: { edit.values[field].flatMap(DraftEdit.date(from:)) ?? .now },
            set: { date in
                edit.values[field] = DraftEdit.string(from: date, dateOnly: record.isStay)
                edit.estimated.remove(field)
                edit.mustSet.remove(field)
            },
        )
    }

    private var symbol: String {
        switch record.mode {
        case "train": "tram.fill"
        case "bus":   "bus.fill"
        case "ferry": "ferry.fill"
        default:      "airplane"
        }
    }
}

private struct FieldRow: View {
    let label: LocalizedStringKey
    let value: String?
    let uncertain: Bool

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Space.m) {
            Text(label)
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .frame(width: 74, alignment: .leading)

            Text(value ?? "Not given")
                .font(Type.body)
                .foregroundStyle(value == nil ? Palette.inkTertiary : Palette.ink)

            if uncertain {
                Image(systemName: "questionmark.circle.fill")
                    .font(.system(size: 13))
                    .foregroundStyle(Palette.unverified)
                    .accessibilityLabel("We were not certain about this")
            }

            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The document contained text shaped like instructions to our parser.
///
/// Shown rather than swallowed: it is usually harmless boilerplate, but the person whose
/// archive it is has the right to know their booking tried to talk to our software.
private struct InstructionWarning: View {
    var body: some View {
        HStack(alignment: .top, spacing: Space.s) {
            Image(systemName: "exclamationmark.shield.fill")
                .foregroundStyle(Palette.unverified)
            Text("This document contained text that looked like instructions to our reader. We ignored it, and we read the booking only.")
                .font(Type.caption)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(Space.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                .fill(Palette.unverified.opacity(0.1))
        )
    }
}
