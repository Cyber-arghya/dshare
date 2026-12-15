import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:gal/gal.dart';
import '../services/api_client.dart';

class FileActionBar extends StatelessWidget {
  final int selectedCount;
  final int totalCount;
  final bool showAlbum;
  final VoidCallback onSelectAll;
  final VoidCallback? onCreateAlbum;
  final VoidCallback? onShareSelected;
  final VoidCallback? onDownloadSelected;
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
    this.onShareSelected,
    this.onDownloadSelected,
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
          if (onDownloadSelected != null)
            IconButton(
              tooltip: 'Download Selected',
              visualDensity: VisualDensity.compact,
              icon: const Icon(Icons.download, size: 19, color: Color(0xFF34D399)),
              onPressed: onDownloadSelected,
            ),
          if (onShareSelected != null)
            IconButton(
              tooltip: selectedCount == 1 ? 'Share Link' : 'Share as Album',
              visualDensity: VisualDensity.compact,
              icon: const Icon(Icons.share, size: 19, color: Color(0xFF38BDF8)),
              onPressed: onShareSelected,
            ),
          if (showAlbum && onCreateAlbum != null && onShareSelected == null)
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
  static List<PopupMenuEntry<String>> buildItemMenuEntries(Map<String, dynamic> item) {
    final isFolder = item['is_folder'] == true;
    final isStarred = item['is_starred'] == true;
    return [
      if (!isFolder)
        const PopupMenuItem(
          value: 'download',
          child: Row(
            children: [
              Icon(Icons.download, size: 18, color: Color(0xFF34D399)),
              SizedBox(width: 10),
              Text('Download'),
            ],
          ),
        ),
      if (!isFolder)
        const PopupMenuItem(
          value: 'share',
          child: Row(
            children: [
              Icon(Icons.share, size: 18, color: Color(0xFF38BDF8)),
              SizedBox(width: 10),
              Text('Share Link'),
            ],
          ),
        ),
      PopupMenuItem(
        value: 'star',
        child: Row(
          children: [
            Icon(
              isStarred ? Icons.star : Icons.star_border,
              size: 18,
              color: const Color(0xFFFBBF24),
            ),
            const SizedBox(width: 10),
            Text(isStarred ? 'Remove Star' : 'Add Star'),
          ],
        ),
      ),
      if (!isFolder)
        const PopupMenuItem(
          value: 'copy',
          child: Row(
            children: [
              Icon(Icons.copy, size: 18, color: Color(0xFF22D3EE)),
              SizedBox(width: 10),
              Text('Copy to Folder'),
            ],
          ),
        ),
      const PopupMenuItem(
        value: 'rename',
        child: Row(
          children: [
            Icon(Icons.edit_outlined, size: 18, color: Color(0xFFCBD5E1)),
            SizedBox(width: 10),
            Text('Rename'),
          ],
        ),
      ),
      const PopupMenuDivider(height: 1),
      const PopupMenuItem(
        value: 'bin',
        child: Row(
          children: [
            Icon(Icons.delete_outline, size: 18, color: Color(0xFFFDA4AF)),
            SizedBox(width: 10),
            Text('Move to Bin', style: TextStyle(color: Color(0xFFFDA4AF))),
          ],
        ),
      ),
    ];
  }

  static Future<void> handleItemMenuAction(
    BuildContext context,
    ApiClient api,
    Map<String, dynamic> item,
    String action,
    VoidCallback onChanged,
  ) async {
    final id = item['id'].toString();
    if (action == 'download') {
      await bulkDownloadMedia(context, api, [item]);
    } else if (action == 'share') {
      await shareFileLink(context, api, item);
    } else if (action == 'copy') {
      await copyItemDialog(context, api, item, onChanged);
    } else if (action == 'star') {
      await bulkStar(context, api, [id], item['is_starred'] != true, onChanged);
    } else if (action == 'rename') {
      await renameItem(context, api, item, onChanged);
    } else if (action == 'bin') {
      await bulkMoveToBin(context, api, [id], onChanged);
    }
  }

  static Future<void> copyItemDialog(
    BuildContext context,
    ApiClient api,
    Map<String, dynamic> item,
    VoidCallback onChanged,
  ) async {
    final id = item['id'].toString();
    final name = (item['name'] ?? 'file').toString();
    List<dynamic> rootItems = [];
    try {
      rootItems = await api.listFiles();
    } catch (_) {}
    final folders = rootItems
        .cast<Map<String, dynamic>>()
        .where((f) => f['is_folder'] == true)
        .toList();
    if (!context.mounted) return;
    final picked = await showDialog<String?>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: const Color(0xFF0F172A),
        title: Text('Copy "$name" to...'),
        content: SizedBox(
          width: double.maxFinite,
          child: ListView(
            shrinkWrap: true,
            children: [
              ListTile(
                leading: const Icon(Icons.home_outlined, color: Color(0xFF38BDF8)),
                title: const Text('My Vault (Root)'),
                onTap: () => Navigator.pop(ctx, ''),
              ),
              ...folders.map(
                (f) => ListTile(
                  leading: const Icon(Icons.folder, color: Color(0xFFFBBF24)),
                  title: Text((f['name'] ?? 'Folder').toString()),
                  onTap: () => Navigator.pop(ctx, f['id'].toString()),
                ),
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, null),
            child: const Text('Cancel'),
          ),
        ],
      ),
    );
    if (picked == null) return;
    try {
      await api.copyFile(id, parentFolderId: picked.isEmpty ? null : picked);
      onChanged();
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Copied "$name"')),
        );
      }
    } catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Copy failed: $e')),
        );
      }
    }
  }

  static Future<void> bulkDownloadMedia(
    BuildContext context,
    ApiClient api,
    List<Map<String, dynamic>> items,
  ) async {
    if (items.isEmpty) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text('Downloading ${items.length} file(s)...')),
    );
    var ok = 0;
    const batchSize = 3;
    for (var i = 0; i < items.length; i += batchSize) {
      final slice = items.sublist(i, (i + batchSize) > items.length ? items.length : i + batchSize);
      await Future.wait(slice.map((item) async {
        try {
          final id = item['id'].toString();
          final name = (item['name'] ?? 'file').toString();
          final mime = (item['mime_type'] ?? '').toString().toLowerCase();
          final file = await api.downloadToTemp(id, name, persistentCache: true);
          if (mime.startsWith('video/')) {
            await Gal.putVideo(file.path);
          } else if (mime.startsWith('image/')) {
            await Gal.putImage(file.path);
          }
          ok++;
        } catch (_) {}
      }));
    }
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Downloaded $ok/${items.length} item(s).')),
      );
    }
  }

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
    await Future.wait(ids.map((id) => api.patchJson('/files/$id/star', {'starred': starred})));
    onDone();
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(starred ? 'Added star to ${ids.length} item(s).' : 'Removed star.')),
      );
    }
  }

  static Future<void> createFolderDialog(
    BuildContext context,
    ApiClient api,
    String? parentFolderId,
    VoidCallback onDone,
  ) async {
    final ctrl = TextEditingController();
    final name = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: const Color(0xFF0F172A),
        title: const Text('New Folder'),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          decoration: const InputDecoration(border: OutlineInputBorder(), labelText: 'Folder name'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, ctrl.text.trim()), child: const Text('Create')),
        ],
      ),
    );
    if (name == null || name.isEmpty) return;
    await api.postJson('/files/folders', {
      'name': name,
      if (parentFolderId != null) 'parent_folder_id': parentFolderId,
    });
    onDone();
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
    await api.patchJson('/files/${item['id']}/rename', {'name': next});
    onDone();
  }

  static Future<void> shareFileLink(
    BuildContext context,
    ApiClient api,
    Map<String, dynamic> item,
  ) async {
    try {
      final res = await api.postJson('/share', {'file_id': item['id']});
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
  final Set<String> _selectedIds = {};
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final res = await widget.api.getJson('/files/trash');
      if (mounted) {
        setState(() {
          _items = (res['files'] as List<dynamic>?) ?? [];
          _selectedIds.clear();
        });
      }
    } catch (_) {
      if (mounted) setState(() => _items = []);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _restoreIds(List<String> ids) async {
    if (ids.isEmpty) return;
    await Future.wait(ids.map((id) => widget.api.postJson('/files/$id/restore', {})));
    widget.onChanged();
    await _load();
  }

  Future<void> _deleteIdsForever(List<String> ids) async {
    if (ids.isEmpty) return;
    await Future.wait(ids.map((id) => widget.api.deleteJson('/files/$id?permanent=true')));
    widget.onChanged();
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: SizedBox(
        height: MediaQuery.of(context).size.height * 0.72,
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 10, 12, 6),
              child: Row(
                children: [
                  const Icon(Icons.delete_outline, color: Color(0xFFFDA4AF), size: 20),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      'Recycle Bin (${_items.length})',
                      style: const TextStyle(fontSize: 15, fontWeight: FontWeight.bold),
                    ),
                  ),
                  if (_items.isNotEmpty) ...[
                    TextButton(
                      onPressed: () => _restoreIds(
                        _selectedIds.isNotEmpty
                            ? _selectedIds.toList()
                            : _items.map((e) => e['id'].toString()).toList(),
                      ),
                      child: Text(
                        _selectedIds.isNotEmpty
                            ? 'Restore (${_selectedIds.length})'
                            : 'Restore All',
                        style: const TextStyle(color: Color(0xFF34D399), fontSize: 12),
                      ),
                    ),
                    TextButton(
                      onPressed: () async {
                        if (_selectedIds.isNotEmpty) {
                          await _deleteIdsForever(_selectedIds.toList());
                        } else {
                          await widget.api.deleteJson('/files/trash');
                          widget.onChanged();
                          await _load();
                        }
                      },
                      child: Text(
                        _selectedIds.isNotEmpty
                            ? 'Delete (${_selectedIds.length})'
                            : 'Empty Bin',
                        style: const TextStyle(color: Color(0xFFFDA4AF), fontSize: 12),
                      ),
                    ),
                  ],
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
                            final sel = _selectedIds.contains(id);
                            return ListTile(
                              leading: Checkbox(
                                value: sel,
                                onChanged: (v) => setState(() {
                                  if (v == true) {
                                    _selectedIds.add(id);
                                  } else {
                                    _selectedIds.remove(id);
                                  }
                                }),
                              ),
                              title: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis),
                              trailing: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  IconButton(
                                    tooltip: 'Restore',
                                    icon: const Icon(Icons.restore, color: Color(0xFF34D399)),
                                    onPressed: () => _restoreIds([id]),
                                  ),
                                  IconButton(
                                    tooltip: 'Delete Permanently',
                                    icon: const Icon(Icons.delete_forever, color: Color(0xFFFDA4AF)),
                                    onPressed: () => _deleteIdsForever([id]),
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
