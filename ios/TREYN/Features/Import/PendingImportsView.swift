import SwiftUI

/// Every booking that has been read and is waiting on the person, each opened on its own.
///
/// The banner used to open the first draft only, so one that could not be finished — a
/// ticket with no arrival time — stood in front of every other booking behind it. Here
/// each is reachable, and one that is not wanted goes with a swipe.
struct PendingImportsView: View {
    @Environment(Archive.self) private var archive
    @Environment(AppSession.self) private var appSession
    @State private var message: String?

    var body: some View {
        List {
            Section {
                ForEach(archive.pendingImports) { job in
                    NavigationLink {
                        ReviewDraftView(job: job)
                    } label: {
                        PendingImportRow(job: job)
                    }
                    .listRowBackground(Palette.surface)
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button(role: .destructive) {
                            Task { message = await archive.discard(job, using: appSession) }
                        } label: {
                            Label("Don't add", systemImage: "trash")
                        }
                        .tint(Palette.alert)
                    }
                }
            } footer: {
                if !archive.pendingImports.isEmpty {
                    VStack(alignment: .leading, spacing: Space.s) {
                        if let message {
                            Text(message).foregroundStyle(Palette.alert)
                        }
                        Text("Swipe left on a booking you don't want. One we couldn't read in full doesn't count towards your month.")
                    }
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkSecondary)
                }
            }
        }
        .scrollContentBackground(.hidden)
        .pageBackground()
        .navigationTitle("Waiting for you")
        .navigationBarTitleDisplayMode(.inline)
        .overlay {
            if archive.pendingImports.isEmpty {
                ContentUnavailableView(
                    "Nothing waiting",
                    systemImage: "tray",
                    description: Text("Every booking you forwarded is in your archive."),
                )
            }
        }
    }
}

private struct PendingImportRow: View {
    let job: ImportJobDTO

    private var first: DraftRecordDTO? { job.records.first }

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(first?.readableHeadline ?? String(localized: "A document with no booking in it"))
                .font(Type.bodyEmphasis)
                .foregroundStyle(Palette.ink)
            if let when = first?.isStay == true ? first?.readableCheckIn : first?.readableDeparture {
                Text(job.records.count > 1 ? "\(when) · \(job.records.count) records" : when)
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkSecondary)
            }
            if let missing = job.records.first(where: { !$0.missing.isEmpty })?.missingSentence {
                Label(missing, systemImage: "exclamationmark.circle.fill")
                    .font(Type.caption)
                    .foregroundStyle(Palette.unverified)
            }
        }
        .padding(.vertical, 2)
    }
}
