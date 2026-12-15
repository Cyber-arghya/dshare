import 'dart:io';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:open_filex/open_filex.dart';
import '../services/api_client.dart';
import '../widgets/file_actions.dart';
import 'full_screen_gallery.dart';

class VaultTab extends StatefulWidget {
  final ApiClient api;
  final VoidCallback onProfileChanged;

  const VaultTab({
    super.key,
    required this.api,
    required this.onProfileChanged,
  });

  @override
  State<VaultTab> createState() => _VaultTabState();
}

class _VaultTabState extends State<VaultTab> {
  List<dynamic> _files = [];
  final Set<String> _selectedIds = {};
  bool _loading = true;
  bool _uploading = false;
  bool _onlyStarred = false;
  bool _showSearch = false;
  String _searchQuery = '';
  String? _error;
  final List<Map<String, String>> _crumbs = [];

  String? get _currentFolderId => _crumbs.isEmpty ? null : _crumbs.last['id'];

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      List<dynamic> list;
      if (_searchQuery.trim().isNotEmpty) {
        final res = await widget.api.getJson(
          '/files/search?q=${Uri.encodeComponent(_searchQuery.trim())}',
        );
        list = (res['files'] as List<dynamic>?) ?? [];
      } else if (_onlyStarred) {
        final res = await widget.api.getJson('/files/starred');
        list = (res['files'] as List<dynamic>?) ?? [];
      } else {
        list = await widget.api.listFiles(parentId: _currentFolderId);
      }
      setState(() => _files = list);
    } catch (e) {
      setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _pickAndUpload() async {
    final res = await FilePicker.platform.pickFiles(allowMultiple: true);
    if (res == null || res.files.isEmpty) return;
    setState(() {
      _uploading = true;
      _error = null;
    });
    try {
      for (final pf in res.files) {
        if (pf.path == null) continue;
        await widget.api.uploadFile(
          File(pf.path!),
          parentFolderId: _currentFolderId,
        );
      }
      widget.onProfileChanged();
      await _load();
    } catch (e) {
      setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _uploading ? null : _pickAndUpload,
        icon: Icon(_uploading ? Icons.hourglass_top : Icons.upload_file),
        label: Text(_uploading ? 'Uploading...' : 'Upload'),
      ),
      body: RefreshIndicator(
        onRefresh: _load,
        child: Column(
          children: [
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              color: const Color(0xFF0F172A),
              child: Row(
                children: [
                  Expanded(
                    child: Wrap(
                      spacing: 6,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        ActionChip(
                          label: const Text('My Vault'),
                          onPressed: () {
                            _crumbs.clear();
                            _load();
                          },
                        ),
                        for (var i = 0; i < _crumbs.length; i++)
                          ActionChip(
                            label: Text(_crumbs[i]['name'] ?? 'Folder'),
                            onPressed: () {
                              _crumbs.removeRange(i + 1, _crumbs.length);
                              _load();
                            },
                          ),
                      ],
                    ),
                  ),
                  IconButton(
                    tooltip: 'Search Vault',
                    icon: Icon(
                      _showSearch ? Icons.search_off : Icons.search,
                      color: _showSearch ? const Color(0xFF38BDF8) : const Color(0xFF94A3B8),
                      size: 20,
                    ),
                    onPressed: () {
                      setState(() {
                        _showSearch = !_showSearch;
                        if (!_showSearch && _searchQuery.isNotEmpty) {
                          _searchQuery = '';
                          _load();
                        }
                      });
                    },
                  ),
                  IconButton(
                    tooltip: 'Starred Only',
                    icon: Icon(
                      _onlyStarred ? Icons.star : Icons.star_border,
                      color: _onlyStarred ? const Color(0xFFFBBF24) : const Color(0xFF94A3B8),
                      size: 20,
                    ),
                    onPressed: () {
                      setState(() => _onlyStarred = !_onlyStarred);
                      _load();
                    },
                  ),
                  IconButton(
                    tooltip: 'New Folder',
                    icon: const Icon(Icons.create_new_folder_outlined, color: Color(0xFF38BDF8), size: 20),
                    onPressed: () => FileActionsHelper.createFolderDialog(
                      context,
                      widget.api,
                      _currentFolderId,
                      _load,
                    ),
                  ),
                  IconButton(
                    tooltip: 'Recycle Bin',
                    icon: const Icon(Icons.delete_outline, color: Color(0xFFFDA4AF), size: 20),
                    onPressed: () => FileActionsHelper.openBinSheet(
                      context,
                      widget.api,
                      () {
                        widget.onProfileChanged();
                        _load();
                      },
                    ),
                  ),
                ],
              ),
            ),
            if (_showSearch)
              Container(
                color: const Color(0xFF0F172A),
                padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
                child: TextField(
                  autofocus: true,
                  decoration: const InputDecoration(
                    hintText: 'Search files in vault...',
                    isDense: true,
                    prefixIcon: Icon(Icons.search, size: 18),
                    border: OutlineInputBorder(),
                  ),
                  onSubmitted: (val) {
                    setState(() => _searchQuery = val);
                    _load();
                  },
                ),
              ),
            if (_selectedIds.isNotEmpty)
              FileActionBar(
                selectedCount: _selectedIds.length,
                totalCount: _files.length,
                showAlbum: false,
                onSelectAll: () {
                  setState(() {
                    if (_selectedIds.length == _files.length) {
                      _selectedIds.clear();
                    } else {
                      _selectedIds.addAll(_files.map((f) => f['id'].toString()));
                    }
                  });
                },
                onDownloadSelected: () {
                  final sel = _files
                      .where((f) => _selectedIds.contains(f['id'].toString()) && f['is_folder'] != true)
                      .cast<Map<String, dynamic>>()
                      .toList();
                  FileActionsHelper.bulkDownloadMedia(context, widget.api, sel);
                },
                onStarSelected: () => FileActionsHelper.bulkStar(
                  context,
                  widget.api,
                  _selectedIds.toList(),
                  true,
                  () {
                    setState(() => _selectedIds.clear());
                    _load();
                  },
                ),
                onDeleteSelected: () => FileActionsHelper.bulkMoveToBin(
                  context,
                  widget.api,
                  _selectedIds.toList(),
                  () {
                    setState(() => _selectedIds.clear());
                    widget.onProfileChanged();
                    _load();
                  },
                ),
                onClear: () => setState(() => _selectedIds.clear()),
              ),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.all(12),
                child: Text(_error!, style: const TextStyle(color: Color(0xFFFDA4AF))),
              ),
            Expanded(
              child: _loading
                  ? const Center(child: CircularProgressIndicator())
                  : _files.isEmpty
                      ? const Center(child: Text('This folder is empty.'))
                      : ListView.separated(
                          itemCount: _files.length,
                          separatorBuilder: (_, __) => const Divider(height: 1, color: Color(0xFF1E293B)),
                          itemBuilder: (_, idx) {
                            final f = _files[idx] as Map<String, dynamic>;
                            final id = f['id'].toString();
                            final isFolder = f['is_folder'] == true;
                            final isSelected = _selectedIds.contains(id);
                            final name = (f['name'] ?? 'File').toString();
                            final size = (f['size_bytes'] as num?) ?? 0;
                            return ListTile(
                              selected: isSelected,
                              selectedTileColor: const Color(0xFF0C4A6E).withValues(alpha: 0.35),
                              leading: Icon(
                                isSelected
                                    ? Icons.check_circle
                                    : isFolder
                                        ? Icons.folder
                                        : Icons.insert_drive_file,
                                color: isSelected
                                    ? const Color(0xFF38BDF8)
                                    : isFolder
                                        ? const Color(0xFFFBBF24)
                                        : const Color(0xFF38BDF8),
                              ),
                              title: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis),
                              subtitle: Text(
                                isFolder ? 'Folder' : formatBytes(size),
                                style: const TextStyle(fontSize: 12, color: Color(0xFF94A3B8)),
                              ),
                              trailing: PopupMenuButton<String>(
                                onSelected: (act) {
                                  if (act == 'star') {
                                    FileActionsHelper.bulkStar(
                                      context,
                                      widget.api,
                                      [id],
                                      f['is_starred'] != true,
                                      _load,
                                    );
                                  } else if (act == 'rename') {
                                    FileActionsHelper.renameItem(context, widget.api, f, _load);
                                  } else if (act == 'share') {
                                    FileActionsHelper.shareFileLink(context, widget.api, f);
                                  } else if (act == 'bin') {
                                    FileActionsHelper.bulkMoveToBin(
                                      context,
                                      widget.api,
                                      [id],
                                      () {
                                        widget.onProfileChanged();
                                        _load();
                                      },
                                    );
                                  }
                                },
                                itemBuilder: (_) => [
                                  PopupMenuItem(
                                    value: 'star',
                                    child: Text(f['is_starred'] == true ? 'Remove Star' : 'Add Star'),
                                  ),
                                  const PopupMenuItem(value: 'rename', child: Text('Rename')),
                                  if (!isFolder)
                                    const PopupMenuItem(value: 'share', child: Text('Share Link')),
                                  const PopupMenuItem(value: 'bin', child: Text('Move to Bin')),
                                ],
                              ),
                              onLongPress: () => setState(() {
                                if (isSelected) {
                                  _selectedIds.remove(id);
                                } else {
                                  _selectedIds.add(id);
                                }
                              }),
                              onTap: () async {
                                if (_selectedIds.isNotEmpty) {
                                  setState(() {
                                    if (isSelected) {
                                      _selectedIds.remove(id);
                                    } else {
                                      _selectedIds.add(id);
                                    }
                                  });
                                  return;
                                }
                                if (isFolder) {
                                  _crumbs.add({
                                    'id': f['id'].toString(),
                                    'name': name,
                                  });
                                  await _load();
                                } else {
                                  final mime = (f['mime_type'] ?? '').toString().toLowerCase();
                                  final id = f['id'].toString();
                                  if (mime.startsWith('image/')) {
                                    final images = _files
                                        .where((x) => (x['mime_type'] ?? '')
                                            .toString()
                                            .toLowerCase()
                                            .startsWith('image/'))
                                        .cast<Map<String, dynamic>>()
                                        .toList();
                                    final imgIdx = images.indexWhere((x) => x['id'].toString() == id);
                                    if (!context.mounted) return;
                                    await Navigator.of(context).push(
                                      MaterialPageRoute<void>(
                                        builder: (_) => FullScreenGallery(
                                          api: widget.api,
                                          items: images,
                                          initialIndex: imgIdx < 0 ? 0 : imgIdx,
                                        ),
                                      ),
                                    );
                                  } else {
                                    if (!context.mounted) return;
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      SnackBar(content: Text('Opening $name...')),
                                    );
                                    try {
                                      final localFile = await widget.api.downloadToTemp(id, name);
                                      final res = await OpenFilex.open(localFile.path);
                                      if (res.type != ResultType.done && context.mounted) {
                                        ScaffoldMessenger.of(context).showSnackBar(
                                          SnackBar(content: Text('Cannot open $name: ${res.message}')),
                                        );
                                      }
                                    } catch (e) {
                                      if (context.mounted) {
                                        ScaffoldMessenger.of(context).showSnackBar(
                                          SnackBar(content: Text('Open failed: $e')),
                                        );
                                      }
                                    }
                                  }
                                }
                              },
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
