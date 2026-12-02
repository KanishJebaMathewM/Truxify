import 'package:flutter/material.dart';

import '../services/offline_action_queue.dart';

/// Compact banner shown whenever [OfflineActionQueue] has queued actions
/// waiting to sync or conflicts requiring driver attention.
///
/// Tapping the banner opens [QueuedActionsSheet] to inspect the ordered queue.
class PendingSyncIndicator extends StatelessWidget {
  const PendingSyncIndicator({
    super.key,
    this.queue,
  });

  final OfflineActionQueue? queue;

  @override
  Widget build(BuildContext context) {
    final targetQueue = queue ?? OfflineActionQueue.instance;

    return AnimatedBuilder(
      animation: targetQueue,
      builder: (context, _) {
        if (!targetQueue.hasPendingOrConflicts) {
          return const SizedBox.shrink();
        }

        final pending = targetQueue.pendingCount;
        final conflicts = targetQueue.conflictCount;
        final hasConflicts = conflicts > 0;
        final isReplaying = targetQueue.isReplaying;

        final Color bgColor = hasConflicts
            ? const Color(0xFFFEE2E2)
            : const Color(0xFFFEF3C7);
        final Color fgColor = hasConflicts
            ? const Color(0xFF991B1B)
            : const Color(0xFF92400E);

        final String headline;
        if (hasConflicts && pending > 0) {
          headline = '$pending pending sync · $conflicts conflict${conflicts == 1 ? '' : 's'}';
        } else if (hasConflicts) {
          headline = '$conflicts offline sync conflict${conflicts == 1 ? '' : 's'}';
        } else if (isReplaying) {
          headline = 'Syncing $pending queued action${pending == 1 ? '' : 's'}...';
        } else {
          headline = '$pending action${pending == 1 ? '' : 's'} pending sync';
        }

        return Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: Material(
            color: bgColor,
            borderRadius: BorderRadius.circular(12),
            child: InkWell(
              borderRadius: BorderRadius.circular(12),
              onTap: () => showModalBottomSheet<void>(
                context: context,
                isScrollControlled: true,
                builder: (_) => QueuedActionsSheet(queue: targetQueue),
              ),
              child: Padding(
                padding:
                    const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                child: Row(
                  children: [
                    if (isReplaying)
                      SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: fgColor,
                        ),
                      )
                    else
                      Icon(
                        hasConflicts
                            ? Icons.warning_amber_rounded
                            : Icons.cloud_upload_outlined,
                        color: fgColor,
                        size: 20,
                      ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            headline,
                            style: TextStyle(
                              color: fgColor,
                              fontWeight: FontWeight.w700,
                              fontSize: 13,
                            ),
                          ),
                          Text(
                            'Tap to view queued actions',
                            style: TextStyle(
                              color: fgColor.withValues(alpha: 0.8),
                              fontSize: 11,
                            ),
                          ),
                        ],
                      ),
                    ),
                    Icon(Icons.chevron_right_rounded, color: fgColor),
                  ],
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}

/// Modal bottom sheet displaying the ordered list of queued offline actions
/// and any sync conflicts.
class QueuedActionsSheet extends StatelessWidget {
  const QueuedActionsSheet({
    super.key,
    this.queue,
  });

  final OfflineActionQueue? queue;

  @override
  Widget build(BuildContext context) {
    final targetQueue = queue ?? OfflineActionQueue.instance;

    return SafeArea(
      child: AnimatedBuilder(
        animation: targetQueue,
        builder: (context, _) {
          final items = targetQueue.items;

          return Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    const Expanded(
                      child: Text(
                        'Queued Offline Actions',
                        style: TextStyle(
                          fontSize: 17,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                    if (targetQueue.pendingCount > 0)
                      TextButton.icon(
                        onPressed: targetQueue.isReplaying
                            ? null
                            : () => targetQueue.replayPending(),
                        icon: const Icon(Icons.sync_rounded, size: 18),
                        label: const Text('Sync Now'),
                      ),
                  ],
                ),
                const SizedBox(height: 8),
                if (items.isEmpty)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 24),
                    child: Center(
                      child: Text('All offline actions have been synced.'),
                    ),
                  )
                else
                  ConstrainedBox(
                    constraints: BoxConstraints(
                      maxHeight: MediaQuery.of(context).size.height * 0.55,
                    ),
                    child: ListView.separated(
                      shrinkWrap: true,
                      itemCount: items.length,
                      separatorBuilder: (_, __) => const Divider(height: 1),
                      itemBuilder: (context, index) {
                        final item = items[index];
                        final isConflict =
                            item.status == OfflineActionStatus.conflict;

                        return ListTile(
                          contentPadding:
                              const EdgeInsets.symmetric(vertical: 4),
                          leading: Icon(
                            _iconFor(item.actionType),
                            color: isConflict
                                ? Colors.red.shade700
                                : Colors.amber.shade800,
                          ),
                          title: Text(
                            '${item.actionType.displayLabel} · ${item.summary}',
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontWeight: FontWeight.w600,
                              fontSize: 14,
                            ),
                          ),
                          subtitle: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                isConflict
                                    ? (item.conflictMessage ??
                                        'Sync conflict detected')
                                    : 'Pending sync · Retries: ${item.retryCount}',
                                style: TextStyle(
                                  fontSize: 12,
                                  color: isConflict
                                      ? Colors.red.shade700
                                      : Colors.grey.shade700,
                                ),
                              ),
                            ],
                          ),
                          trailing: isConflict
                              ? Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    IconButton(
                                      tooltip: 'Retry',
                                      icon: const Icon(Icons.refresh_rounded),
                                      onPressed: () =>
                                          targetQueue.retryConflict(item.id),
                                    ),
                                    IconButton(
                                      tooltip: 'Dismiss',
                                      icon: const Icon(Icons.close_rounded),
                                      onPressed: () =>
                                          targetQueue.dismissItem(item.id),
                                    ),
                                  ],
                                )
                              : const Icon(
                                  Icons.schedule_rounded,
                                  size: 18,
                                ),
                        );
                      },
                    ),
                  ),
              ],
            ),
          );
        },
      ),
    );
  }

  static IconData _iconFor(OfflineActionType type) {
    switch (type) {
      case OfflineActionType.statusUpdate:
        return Icons.local_shipping_outlined;
      case OfflineActionType.note:
        return Icons.sticky_note_2_outlined;
      case OfflineActionType.locationPing:
        return Icons.my_location_rounded;
    }
  }
}
