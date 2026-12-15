import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../services/api_client.dart';

class FileActionBar extends StatelessWidget {
  final int selectedCount;
  final int totalCount;
  final bool showAlbum;
  final VoidCallback onSelectAll;
  final VoidCallback? onCreateAlbum;
  final VoidCallback onStarSelected;
  final VoidCallback onDeleteSelected;
  final VoidCallback onClear;

  const FileActionBar({
    super.key,
    required this.selectedCount,
    required this.totalCount,
    this.showAlbum = false,
    required this.onSelectAll,
    this.onCreateAlbum,
    required this.onStarSelected,
    required this.onDeleteSelected,
    required this.onClear,
  });

  @override
  Widget build(BuildContext context) {
    final allSelected = totalCount > 0 && selectedCount == totalCount;
    return Container(
      color: const Color(0xFF0C4A6E),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
      child: Row(
        children: [
          Text(
            '$selectedCount selected',
            style: const TextStyle(fontSize: 12, fontWeight: FontWeight.bold, color: Colors.white),
          ),
          const Spacer(),
          IconButton(
            tooltip: allSelected ? 'Deselect All' : 'Select All',
            visualDensity: VisualDensity.compact,
            icon: Icon(
              allSelected ? Icons.deselect : Icons.select_all,
              size: 19,
              color: Colors.white,
            ),
            onPressed: onSelectAll,
          ),
          if (showAlbum && onCreateAlbum != null)
            IconButton(
              tooltip: 'Create Album',
              visualDensity: VisualDensity.compact,
              icon: const Icon(Icons.photo_album_outlined, size: 19, color: Colors.white),
              onPressed: onCreateAlbum,
            ),
          IconButton(
            tooltip: 'Star Selected',
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.star_outline, size: 19, color: Color(0xFFFBBF24)),
            onPressed: onStarSelected,
          ),
          IconButton(
            tooltip: 'Move to Bin',
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.delete_outline, size: 19, color: Color(0xFFFDA4AF)),
            onPressed: onDeleteSelected,
          ),
          IconButton(
            tooltip: 'Cancel Selection',
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.close, size: 19, color: Colors.white70),
            onPressed: onClear,
          ),
        ],
      ),
    );
  }
}

class FileActionsHelper {
  static Future<void> bulkMoveToBin(
    BuildContext context,
    ApiClient api,
    List<String> ids,
    VoidCallback onDone,
  ) async {
    if (ids.isEmpty) return;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: const Color(0xFF0F172A),
        title: const Text('Move to Bin?'),
        content: Text('Move ${ids.length} item(s) to Bin? You can restore them later.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Move to Bin')),
        ],
      ),
    );
    if (ok != true) return;
    await Future.wait(ids.map((id) => api.deleteJson('/files/$id')));
    onDone();
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Moved ${ids.length} item(s) to Bin.')),
      );
    }
  }

  static Future<void> bulkStar(
    BuildContext context,
    ApiClient api,
    List<String> ids,
    bool starred,
    VoidCallback onDone,
  ) async {
    if (ids.isEmpty) return;
    await Future.wait(ids.map((id) => api.patchJson('/files/$id/star', {'is_starred': starred})));
    onDone();
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(starred ? 'Added star to ${ids.length} item(s).' : 'Removed star.')),
      );
    }
  }

  static Future<void> renameItem(
    BuildContext context,
    ApiClient api,
    Map<String, dynamic> item,
    VoidCallback onDone,
  ) async {
    final ctrl = TextEditingController(text: (item['name'] ?? '').toString());
    final next = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: const Color(0xFF0F172A),
        title: const Text('Rename'),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          decoration: const InputDecoration(border: OutlineInputBorder(), labelText: 'New name'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, ctrl.text.trim()), child: const Text('Save')),
        ],
      ),
    );
    if (next == null || next.isEmpty || next == item['name']) return;
    await api.patchJson('/files/${item['id']}', {'name': next});
    onDone();
  }

  static Future<void> shareFileLink(
    BuildContext context,
    ApiClient api,
    Map<String, dynamic> item,
  ) async {
    try {
      final res = await api.postJson('/files/${item['id']}/share', {});
      final token = (res['short_token'] ?? '').toString();
      final webUrl = api.baseUrl.replaceFirst('dshare-api.', 'cloud.');
      final link = '$webUrl/s/$token';
      await Clipboard.setData(ClipboardData(text: link));
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Share link copied: $link')),
        );
      }
    } catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Share failed: $e')),
        );
      }
    }
  }

  static Future<void> createAlbumDialog(
    BuildContext context,
    ApiClient api,
    List<String> fileIds,
    VoidCallback onCreated,
  ) async {
    if (fileIds.isEmpty) return;
    final titleCtrl = TextEditingController(text: 'Shared Album');
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: const Color(0xFF0F172A),
        title: Text('Create Album (${fileIds.length} items)'),
        content: TextField(
          controller: titleCtrl,
          autofocus: true,
          decoration: const InputDecoration(border: OutlineInputBorder(), labelText: 'Album Title'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Create')),
        ],
      ),
    );
    if (ok != true || titleCtrl.text.trim().isEmpty) return;
    try {
      final res = await api.postJson('/share/album', {
        'title': titleCtrl.text.trim(),
        'file_ids': fileIds,
      });
      final token = (res['short_token'] ?? '').toString();
      final webUrl = api.baseUrl.replaceFirst('dshare-api.', 'cloud.');
      final link = '$webUrl/a/$token';
      await Clipboard.setData(ClipboardData(text: link));
      onCreated();
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Album created & link copied: $link')),
        );
      }
    } catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Album failed: $e')),
        );
      }
    }
  }

  static Future<void> openBinSheet(
    BuildContext context,
    ApiClient api,
    VoidCallback onChanged,
  ) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: const Color(0xFF0F172A),
      builder: (ctx) => _BinSheet(api: api, onChanged: onChanged),
    );
  }
}

class _BinSheet extends StatefulWidget {
  final ApiClient api;
  final VoidCallback onChanged;
  const _BinSheet({required this.api, required this.onChanged});

  @override
  State<_BinSheet> createState() => _BinSheetState();
}

class _BinSheetState extends State<_BinSheet> {
  List<dynamic> _items = [];
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final res = await widget.api.getJson('/files/bin');
      if (mounted) setState(() => _items = (res['files'] as List<dynamic>?) ?? []);
    } catch (_) {
      if (mounted) setState(() => _items = []);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: SizedBox(
        height: MediaQuery.of(context).size.height * 0.65,
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 12, 8),
              child: Row(
                children: [
                  const Icon(Icons.delete_outline, color: Color(0xFFFDA4AF)),
                  const SizedBox(width: 8),
                  const Expanded(
                    child: Text('Recycle Bin', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
                  ),
                  if (_items.isNotEmpty)
                    TextButton(
                      onPressed: () async {
                        await widget.api.deleteJson('/files/bin');
                        widget.onChanged();
                        await _load();
                      },
                      child: const Text('Empty Bin', style: TextStyle(color: Color(0xFFFDA4AF))),
                    ),
                ],
              ),
            ),
            const Divider(height: 1, color: Color(0xFF1E293B)),
            Expanded(
              child: _loading
                  ? const Center(child: CircularProgressIndicator())
                  : _items.isEmpty
                      ? const Center(child: Text('Bin is empty.'))
                      : ListView.builder(
                          itemCount: _items.length,
                          itemBuilder: (_, idx) {
                            final f = _items[idx] as Map<String, dynamic>;
                            final id = f['id'].toString();
                            final name = (f['name'] ?? 'Item').toString();
                            return ListTile(
                              title: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis),
                              trailing: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  IconButton(
                                    tooltip: 'Restore',
                                    icon: const Icon(Icons.restore, color: Color(0xFF34D399)),
                                    onPressed: () async {
                                      await widget.api.postJson('/files/$id/restore', {});
                                      widget.onChanged();
                                      await _load();
                                    },
                                  ),
                                  IconButton(
                                    tooltip: 'Delete Permanently',
                                    icon: const Icon(Icons.delete_forever, color: Color(0xFFFDA4AF)),
                                    onPressed: () async {
                                      await widget.api.deleteJson('/files/$id?permanent=true');
                                      widget.onChanged();
                                      await _load();
                                    },
                                  ),
                                ],
                              ),
                            );
                          },
                        ),
            ),
          ],
        ),
      ),
    );
  }
}
