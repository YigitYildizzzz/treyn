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

    private var canConfirm: Bool {
        !isConfirming && !job.records.isEmpty && job.records.allSatisfy(\.isReady)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.l) {
                heading

                ForEach(job.records) { record in
                    DraftRecordCard(record: record)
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
        .background(Palette.paper)
        .scrollIndicators(.hidden)
        .navigationTitle("Check this over")
        .navigationBarTitleDisplayMode(.inline)
        .animation(.snappy(duration: 0.2), value: errorMessage)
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

            // Editing and deleting a filed record are promised on the website and are
            // genuinely coming, but they are not built yet. Saying so here would be a
            // promise the next screen cannot keep, so this says what is true today.
            Text("We keep what you confirm, and nothing else.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
        }
        .padding(.top, Space.s)
    }

    private func confirm() {
        isConfirming = true
        errorMessage = nil
        Task {
            let failure = await archive.confirm(job, using: appSession)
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

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            HStack(spacing: Space.s) {
                Image(systemName: record.isStay ? "bed.double.fill" : symbol)
                    .foregroundStyle(Palette.navy)
                VStack(alignment: .leading, spacing: 1) {
                    Text(record.headline)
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
                    FieldRow(label: "Check in", value: record.checkIn,
                             uncertain: record.uncertain.contains("check_in"))
                    FieldRow(label: "Check out", value: record.checkOut,
                             uncertain: record.uncertain.contains("check_out"))
                    FieldRow(label: "Place", value: record.destinationCity ?? record.originCity,
                             uncertain: record.uncertain.contains("destination_city"))
                } else {
                    FieldRow(label: "From", value: record.originCity,
                             uncertain: record.uncertain.contains("origin_city"))
                    FieldRow(label: "To", value: record.destinationCity,
                             uncertain: record.uncertain.contains("destination_city"))
                    FieldRow(label: "Departs", value: record.readableDeparture,
                             uncertain: record.uncertain.contains("departure_local"))
                    FieldRow(label: "Arrives", value: record.readableArrival,
                             uncertain: record.uncertain.contains("arrival_local"))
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

            if !record.missing.isEmpty {
                Text("Missing: \(record.missing.joined(separator: ", "))")
                    .font(Type.caption)
                    .foregroundStyle(Palette.alert)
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
    let label: String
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
