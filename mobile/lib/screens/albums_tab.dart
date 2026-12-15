import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../services/api_client.dart';
import 'full_screen_gallery.dart';

class AlbumsTab extends StatefulWidget {
  final ApiClient api;

  const AlbumsTab({super.key, required this.api});

  @override
  State<AlbumsTab> createState() => AlbumsTabState();
}

class AlbumsTabState extends State<AlbumsTab> {
  List<dynamic> _albums = [];
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    reload();
  }

  Future<void> reload() async {
    if (mounted) {
      setState(() {
        _loading = _albums.isEmpty;
        _error = null;
      });
    }
    try {
      final list = await widget.api.listAlbums();
      if (mounted) {
        setState(() {
          _albums = list;
          _loading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = e.toString();
          _loading = false;
        });
      }
    }
  }

  Future<void> _copyAlbumLink(String shortToken) async {
    final link = '${widget.api.webUrl}/a/$shortToken';
    await Clipboard.setData(ClipboardData(text: link));
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text('Album link copied: $link')),
    );
  }

  Future<void> _renameAlbum(Map<String, dynamic> album) async {
    final id = (album['id'] ?? '').toString();
    final oldTitle = (album['title'] ?? 'Shared Album').toString();
    final fileIds = ((album['file_ids'] as List<dynamic>?) ?? [])
        .map((e) => e.toString())
        .toList();
    final ctrl = TextEditingController(text: oldTitle);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: const Color(0xFF0F172A),
        title: const Text('Rename Album'),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          decoration: const InputDecoration(
            border: OutlineInputBorder(),
            labelText: 'Album Title',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Save'),
          ),
        ],
      ),
    );
    if (ok != true || ctrl.text.trim().isEmpty) return;
    try {
      await widget.api.updateAlbum(id, ctrl.text.trim(), fileIds);
      await reload();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Album renamed')),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Rename failed: $e')),
      );
    }
  }

  Future<void> _deleteAlbum(Map<String, dynamic> album) async {
    final id = (album['id'] ?? '').toString();
    final title = (album['title'] ?? 'Album').toString();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: const Color(0xFF0F172A),
        title: const Text('Delete Album?'),
        content: Text(
          'Delete "$title"? Your photos will remain safe in your vault, only the album & share link will be removed.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: const Color(0xFFEF4444)),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await widget.api.deleteAlbum(id);
      await reload();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Album deleted')),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Delete failed: $e')),
      );
    }
  }

  Future<void> _openAlbum(Map<String, dynamic> album) async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => AlbumDetailScreen(
          api: widget.api,
          albumSummary: album,
          onAlbumUpdated: reload,
        ),
      ),
    );
    await reload();
  }

  Future<void> _openCreateAlbumSheet() async {
    final created = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: const Color(0xFF0F172A),
      builder: (_) => _CreateAlbumSheet(api: widget.api),
    );
    if (created == true) {
      await reload();
    }
  }

  @override
  Widget build(BuildContext context) {
    final authHeaders = widget.api.authHeaders();
    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _openCreateAlbumSheet,
        backgroundColor: const Color(0xFF0EA5E9),
        foregroundColor: Colors.white,
        icon: const Icon(Icons.add_photo_alternate_outlined),
        label: const Text('New Album'),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _error != null && _albums.isEmpty
              ? Center(
                  child: Padding(
                    padding: const EdgeInsets.all(24),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          'Failed to load albums: $_error',
                          textAlign: TextAlign.center,
                          style: const TextStyle(color: Color(0xFFFCA5A5)),
                        ),
                        const SizedBox(height: 12),
                        FilledButton.icon(
                          onPressed: reload,
                          icon: const Icon(Icons.refresh),
                          label: const Text('Retry'),
                        ),
                      ],
                    ),
                  ),
                )
              : RefreshIndicator(
                  onRefresh: reload,
                  child: _albums.isEmpty
                      ? ListView(
                          children: [
                            const SizedBox(height: 120),
                            const Icon(
                              Icons.photo_album_outlined,
                              size: 56,
                              color: Color(0xFF475569),
                            ),
                            const SizedBox(height: 12),
                            const Center(
                              child: Text(
                                'No albums yet',
                                style: TextStyle(
                                  fontSize: 16,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            ),
                            const SizedBox(height: 6),
                            const Center(
                              child: Text(
                                'Tap "New Album" below to group & share photos.',
                                style: TextStyle(
                                  fontSize: 12,
                                  color: Color(0xFF94A3B8),
                                ),
                              ),
                            ),
                            const SizedBox(height: 18),
                            Center(
                              child: FilledButton.icon(
                                onPressed: _openCreateAlbumSheet,
                                icon: const Icon(Icons.add),
                                label: const Text('Create Album'),
                              ),
                            ),
                          ],
                        )
                      : GridView.builder(
                          padding: const EdgeInsets.fromLTRB(10, 10, 10, 88),
                          gridDelegate:
                              const SliverGridDelegateWithFixedCrossAxisCount(
                            crossAxisCount: 2,
                            crossAxisSpacing: 10,
                            mainAxisSpacing: 10,
                            childAspectRatio: 0.84,
                          ),
                          itemCount: _albums.length,
                          itemBuilder: (_, idx) {
                            final album = _albums[idx] as Map<String, dynamic>;
                            final title = (album['title'] ?? 'Album').toString();
                            final shortToken =
                                (album['short_token'] ?? '').toString();
                            final count = (album['item_count'] as num?) ?? 0;
                            final totalBytes =
                                (album['total_bytes'] as num?) ?? 0;
                            final coverId =
                                album['cover_file_id']?.toString();
                            final locked = album['password_protected'] == true;

                            return InkWell(
                              borderRadius: BorderRadius.circular(14),
                              onTap: () => _openAlbum(album),
                              child: Container(
                                decoration: BoxDecoration(
                                  color: const Color(0xFF0F172A),
                                  borderRadius: BorderRadius.circular(14),
                                  border: Border.all(
                                    color: const Color(0xFF1E293B),
                                  ),
                                ),
                                clipBehavior: Clip.antiAlias,
                                child: Column(
                                  crossAxisAlignment:
                                      CrossAxisAlignment.stretch,
                                  children: [
                                    Expanded(
                                      child: Stack(
                                        fit: StackFit.expand,
                                        children: [
                                          if (coverId != null &&
                                              coverId.isNotEmpty)
                                            Image.network(
                                              widget.api.thumbUrl(coverId),
                                              headers: authHeaders,
                                              cacheWidth: 420,
                                              fit: BoxFit.cover,
                                              errorBuilder: (_, __, ___) =>
                                                  Image.network(
                                                widget.api.streamUrl(coverId),
                                                headers: authHeaders,
                                                cacheWidth: 420,
                                                fit: BoxFit.cover,
                                                errorBuilder: (_, __, ___) =>
                                                    _emptyCover(),
                                              ),
                                            )
                                          else
                                            _emptyCover(),
                                          if (locked)
                                            Positioned(
                                              top: 8,
                                              left: 8,
                                              child: Container(
                                                padding:
                                                    const EdgeInsets.all(5),
                                                decoration: BoxDecoration(
                                                  color: Colors.black54,
                                                  borderRadius:
                                                      BorderRadius.circular(8),
                                                ),
                                                child: const Icon(
                                                  Icons.lock,
                                                  size: 14,
                                                  color: Color(0xFFFBBF24),
                                                ),
                                              ),
                                            ),
                                          Positioned(
                                            top: 4,
                                            right: 4,
                                            child: Container(
                                              decoration: BoxDecoration(
                                                color: Colors.black45,
                                                borderRadius:
                                                    BorderRadius.circular(20),
                                              ),
                                              child: PopupMenuButton<String>(
                                                icon: const Icon(
                                                  Icons.more_vert,
                                                  size: 18,
                                                  color: Colors.white,
                                                ),
                                                color: const Color(0xFF0F172A),
                                                onSelected: (v) {
                                                  if (v == 'open') {
                                                    _openAlbum(album);
                                                  } else if (v == 'share') {
                                                    _copyAlbumLink(shortToken);
                                                  } else if (v == 'rename') {
                                                    _renameAlbum(album);
                                                  } else if (v == 'delete') {
                                                    _deleteAlbum(album);
                                                  }
                                                },
                                                itemBuilder: (_) => const [
                                                  PopupMenuItem(
                                                    value: 'open',
                                                    child: Row(
                                                      children: [
                                                        Icon(Icons.open_in_new,
                                                            size: 18,
                                                            color: Color(
                                                                0xFF38BDF8)),
                                                        SizedBox(width: 10),
                                                        Text('Open Album'),
                                                      ],
                                                    ),
                                                  ),
                                                  PopupMenuItem(
                                                    value: 'share',
                                                    child: Row(
                                                      children: [
                                                        Icon(Icons.share,
                                                            size: 18,
                                                            color: Color(
                                                                0xFF22D3EE)),
                                                        SizedBox(width: 10),
                                                        Text('Copy Share Link'),
                                                      ],
                                                    ),
                                                  ),
                                                  PopupMenuItem(
                                                    value: 'rename',
                                                    child: Row(
                                                      children: [
                                                        Icon(Icons.edit,
                                                            size: 18,
                                                            color: Color(
                                                                0xFFFBBF24)),
                                                        SizedBox(width: 10),
                                                        Text('Rename'),
                                                      ],
                                                    ),
                                                  ),
                                                  PopupMenuDivider(),
                                                  PopupMenuItem(
                                                    value: 'delete',
                                                    child: Row(
                                                      children: [
                                                        Icon(
                                                            Icons
                                                                .delete_outline,
                                                            size: 18,
                                                            color: Color(
                                                                0xFFF87171)),
                                                        SizedBox(width: 10),
                                                        Text(
                                                          'Delete Album',
                                                          style: TextStyle(
                                                            color: Color(
                                                                0xFFF87171),
                                                          ),
                                                        ),
                                                      ],
                                                    ),
                                                  ),
                                                ],
                                              ),
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                    Padding(
                                      padding: const EdgeInsets.fromLTRB(
                                          10, 8, 10, 10),
                                      child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: [
                                          Text(
                                            title,
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: const TextStyle(
                                              fontSize: 13.5,
                                              fontWeight: FontWeight.w600,
                                            ),
                                          ),
                                          const SizedBox(height: 2),
                                          Text(
                                            '$count items · ${formatBytes(totalBytes)}',
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: const TextStyle(
                                              fontSize: 11,
                                              color: Color(0xFF94A3B8),
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            );
                          },
                        ),
                ),
    );
  }

  Widget _emptyCover() => Container(
        color: const Color(0xFF1E293B),
        child: const Center(
          child: Icon(
            Icons.photo_album_outlined,
            size: 40,
            color: Color(0xFF475569),
          ),
        ),
      );
}

class AlbumDetailScreen extends StatefulWidget {
  final ApiClient api;
  final Map<String, dynamic> albumSummary;
  final VoidCallback onAlbumUpdated;

  const AlbumDetailScreen({
    super.key,
    required this.api,
    required this.albumSummary,
    required this.onAlbumUpdated,
  });

  @override
  State<AlbumDetailScreen> createState() => _AlbumDetailScreenState();
}

class _AlbumDetailScreenState extends State<AlbumDetailScreen> {
  late String _title;
  late String _shortToken;
  late String _albumId;
  List<Map<String, dynamic>> _files = [];
  final Set<String> _selectedIds = {};
  bool _loading = true;
  bool _locked = false;
  String? _password;
  String? _error;

  @override
  void initState() {
    super.initState();
    _albumId = (widget.albumSummary['id'] ?? '').toString();
    _shortToken = (widget.albumSummary['short_token'] ?? '').toString();
    _title = (widget.albumSummary['title'] ?? 'Album').toString();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await widget.api.getAlbumDetail(
        _shortToken,
        password: _password,
      );
      if (!mounted) return;
      final locked = res['locked'] == true;
      final files = ((res['files'] as List<dynamic>?) ?? [])
          .cast<Map<String, dynamic>>();
      setState(() {
        _title = (res['title'] ?? _title).toString();
        _locked = locked;
        _files = files;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString();
        _loading = false;
      });
    }
  }

  Future<void> _copyLink() async {
    final link = '${widget.api.webUrl}/a/$_shortToken';
    await Clipboard.setData(ClipboardData(text: link));
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text('Album link copied: $link')),
    );
  }

  Future<void> _addPhotos() async {
    final existingIds = _files.map((f) => f['id'].toString()).toSet();
    final picked = await showModalBottomSheet<List<String>>(
      context: context,
      isScrollControlled: true,
      backgroundColor: const Color(0xFF0F172A),
      builder: (_) => _PhotoPickerSheet(
        api: widget.api,
        excludeIds: existingIds,
        confirmLabel: 'Add to Album',
      ),
    );
    if (picked == null || picked.isEmpty) return;
    final nextIds = [...existingIds, ...picked];
    try {
      await widget.api.updateAlbum(_albumId, _title, nextIds);
      widget.onAlbumUpdated();
      await _load();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Added ${picked.length} photo(s)')),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Add failed: $e')),
      );
    }
  }

  Future<void> _removeSelected() async {
    if (_selectedIds.isEmpty) return;
    final remaining = _files
        .map((f) => f['id'].toString())
        .where((id) => !_selectedIds.contains(id))
        .toList();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: const Color(0xFF0F172A),
        title: Text('Remove ${_selectedIds.length} item(s)?'),
        content: const Text(
          'Removed photos will stay in your Vault; they are only removed from this album.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: const Color(0xFFEF4444)),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Remove'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await widget.api.updateAlbum(_albumId, _title, remaining);
      setState(() => _selectedIds.clear());
      widget.onAlbumUpdated();
      await _load();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Remove failed: $e')),
      );
    }
  }

  Future<void> _rename() async {
    final ctrl = TextEditingController(text: _title);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: const Color(0xFF0F172A),
        title: const Text('Rename Album'),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          decoration: const InputDecoration(
            border: OutlineInputBorder(),
            labelText: 'Album Title',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Save'),
          ),
        ],
      ),
    );
    if (ok != true || ctrl.text.trim().isEmpty) return;
    final ids = _files.map((f) => f['id'].toString()).toList();
    try {
      await widget.api.updateAlbum(_albumId, ctrl.text.trim(), ids);
      widget.onAlbumUpdated();
      await _load();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Rename failed: $e')),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final authHeaders = widget.api.authHeaders();
    final pwCtrl = TextEditingController();

    return Scaffold(
      appBar: AppBar(
        backgroundColor: const Color(0xFF0F172A),
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              _selectedIds.isNotEmpty
                  ? '${_selectedIds.length} selected'
                  : _title,
              style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
            ),
            if (_selectedIds.isEmpty)
              Text(
                '${_files.length} items',
                style: const TextStyle(fontSize: 11, color: Color(0xFF94A3B8)),
              ),
          ],
        ),
        actions: _selectedIds.isNotEmpty
            ? [
                IconButton(
                  tooltip: 'Remove from Album',
                  icon: const Icon(Icons.delete_outline, color: Color(0xFFF87171)),
                  onPressed: _removeSelected,
                ),
                IconButton(
                  tooltip: 'Cancel Selection',
                  icon: const Icon(Icons.close),
                  onPressed: () => setState(() => _selectedIds.clear()),
                ),
              ]
            : [
                IconButton(
                  tooltip: 'Add Photos',
                  icon: const Icon(Icons.add_photo_alternate_outlined),
                  onPressed: _addPhotos,
                ),
                IconButton(
                  tooltip: 'Copy Share Link',
                  icon: const Icon(Icons.share_outlined),
                  onPressed: _copyLink,
                ),
                IconButton(
                  tooltip: 'Rename Album',
                  icon: const Icon(Icons.edit_outlined),
                  onPressed: _rename,
                ),
              ],
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _locked
              ? Center(
                  child: Padding(
                    padding: const EdgeInsets.all(24),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const Icon(Icons.lock_outline,
                            size: 48, color: Color(0xFFFBBF24)),
                        const SizedBox(height: 12),
                        const Text(
                          'This album is password protected',
                          style: TextStyle(fontWeight: FontWeight.w600),
                        ),
                        const SizedBox(height: 12),
                        TextField(
                          controller: pwCtrl,
                          obscureText: true,
                          decoration: const InputDecoration(
                            border: OutlineInputBorder(),
                            labelText: 'Album Password',
                          ),
                        ),
                        const SizedBox(height: 12),
                        FilledButton(
                          onPressed: () {
                            _password = pwCtrl.text;
                            _load();
                          },
                          child: const Text('Unlock Album'),
                        ),
                      ],
                    ),
                  ),
                )
              : _error != null
                  ? Center(
                      child: Padding(
                        padding: const EdgeInsets.all(24),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text('Failed to open album: $_error'),
                            const SizedBox(height: 12),
                            FilledButton(
                              onPressed: _load,
                              child: const Text('Retry'),
                            ),
                          ],
                        ),
                      ),
                    )
                  : _files.isEmpty
                      ? Center(
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              const Text('This album has no photos yet.'),
                              const SizedBox(height: 12),
                              FilledButton.icon(
                                onPressed: _addPhotos,
                                icon: const Icon(Icons.add_photo_alternate),
                                label: const Text('Add Photos'),
                              ),
                            ],
                          ),
                        )
                      : RefreshIndicator(
                          onRefresh: _load,
                          child: GridView.builder(
                            padding: const EdgeInsets.all(6),
                            gridDelegate:
                                const SliverGridDelegateWithFixedCrossAxisCount(
                              crossAxisCount: 3,
                              crossAxisSpacing: 4,
                              mainAxisSpacing: 4,
                            ),
                            itemCount: _files.length,
                            itemBuilder: (_, idx) {
                              final item = _files[idx];
                              final id = item['id'].toString();
                              final isSelected = _selectedIds.contains(id);
                              return GestureDetector(
                                onLongPress: () => setState(() {
                                  if (isSelected) {
                                    _selectedIds.remove(id);
                                  } else {
                                    _selectedIds.add(id);
                                  }
                                }),
                                onTap: () {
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
                                  Navigator.of(context).push(
                                    MaterialPageRoute<void>(
                                      builder: (_) => FullScreenGallery(
                                        api: widget.api,
                                        items: _files,
                                        initialIndex: idx,
                                      ),
                                    ),
                                  );
                                },
                                child: Stack(
                                  fit: StackFit.expand,
                                  children: [
                                    Container(
                                      decoration: isSelected
                                          ? BoxDecoration(
                                              border: Border.all(
                                                color: const Color(0xFF38BDF8),
                                                width: 2.5,
                                              ),
                                            )
                                          : null,
                                      child: Image.network(
                                        widget.api.thumbUrl(id),
                                        headers: authHeaders,
                                        cacheWidth: 360,
                                        fit: BoxFit.cover,
                                        errorBuilder: (_, __, ___) =>
                                            Image.network(
                                          widget.api.streamUrl(id),
                                          headers: authHeaders,
                                          cacheWidth: 360,
                                          fit: BoxFit.cover,
                                          errorBuilder: (_, __, ___) =>
                                              Container(
                                            color: const Color(0xFF0F172A),
                                            child: const Icon(
                                              Icons.image,
                                              color: Color(0xFF475569),
                                            ),
                                          ),
                                        ),
                                      ),
                                    ),
                                    if (_selectedIds.isNotEmpty)
                                      Positioned(
                                        top: 4,
                                        left: 4,
                                        child: Icon(
                                          isSelected
                                              ? Icons.check_circle
                                              : Icons.radio_button_unchecked,
                                          color: isSelected
                                              ? const Color(0xFF38BDF8)
                                              : Colors.white70,
                                          size: 20,
                                        ),
                                      ),
                                  ],
                                ),
                              );
                            },
                          ),
                        ),
    );
  }
}

class _CreateAlbumSheet extends StatefulWidget {
  final ApiClient api;

  const _CreateAlbumSheet({required this.api});

  @override
  State<_CreateAlbumSheet> createState() => _CreateAlbumSheetState();
}

class _CreateAlbumSheetState extends State<_CreateAlbumSheet> {
  final _titleCtrl = TextEditingController(text: 'Shared Album');
  final _pwCtrl = TextEditingController();
  final Set<String> _selectedIds = {};
  List<dynamic> _photos = [];
  bool _loading = true;
  bool _submitting = false;

  @override
  void initState() {
    super.initState();
    _loadPhotos();
  }

  Future<void> _loadPhotos() async {
    try {
      final list = await widget.api.listPhotos();
      if (mounted) {
        setState(() {
          _photos = list;
          _loading = false;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _create() async {
    if (_selectedIds.isEmpty || _submitting) return;
    setState(() => _submitting = true);
    try {
      final title = _titleCtrl.text.trim().isEmpty
          ? 'Shared Album'
          : _titleCtrl.text.trim();
      final res = await widget.api.createAlbum(
        title,
        _selectedIds.toList(),
        password: _pwCtrl.text.trim(),
      );
      final token = (res['short_token'] ?? '').toString();
      if (token.isNotEmpty) {
        final link = '${widget.api.webUrl}/a/$token';
        await Clipboard.setData(ClipboardData(text: link));
      }
      if (!mounted) return;
      Navigator.pop(context, true);
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Album created & share link copied')),
      );
    } catch (e) {
      if (!mounted) return;
      setState(() => _submitting = false);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Create album failed: $e')),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final authHeaders = widget.api.authHeaders();
    return DraggableScrollableSheet(
      initialChildSize: 0.85,
      minChildSize: 0.5,
      maxChildSize: 0.95,
      expand: false,
      builder: (_, scrollCtrl) => Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 10),
            child: Row(
              children: [
                const Text(
                  'Create New Album',
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
                ),
                const Spacer(),
                TextButton(
                  onPressed: () => Navigator.pop(context, false),
                  child: const Text('Cancel'),
                ),
                FilledButton(
                  onPressed:
                      _selectedIds.isEmpty || _submitting ? null : _create,
                  child: _submitting
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : Text('Create (${_selectedIds.length})'),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Row(
              children: [
                Expanded(
                  flex: 2,
                  child: TextField(
                    controller: _titleCtrl,
                    decoration: const InputDecoration(
                      isDense: true,
                      border: OutlineInputBorder(),
                      labelText: 'Album Title',
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: TextField(
                    controller: _pwCtrl,
                    obscureText: true,
                    decoration: const InputDecoration(
                      isDense: true,
                      border: OutlineInputBorder(),
                      labelText: 'Password (opt)',
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 10),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _photos.isEmpty
                    ? const Center(child: Text('No photos in your vault yet.'))
                    : GridView.builder(
                        controller: scrollCtrl,
                        padding: const EdgeInsets.all(6),
                        gridDelegate:
                            const SliverGridDelegateWithFixedCrossAxisCount(
                          crossAxisCount: 3,
                          crossAxisSpacing: 4,
                          mainAxisSpacing: 4,
                        ),
                        itemCount: _photos.length,
                        itemBuilder: (_, idx) {
                          final item = _photos[idx] as Map<String, dynamic>;
                          final id = item['id'].toString();
                          final selected = _selectedIds.contains(id);
                          return GestureDetector(
                            onTap: () => setState(() {
                              if (selected) {
                                _selectedIds.remove(id);
                              } else {
                                _selectedIds.add(id);
                              }
                            }),
                            child: Stack(
                              fit: StackFit.expand,
                              children: [
                                Container(
                                  decoration: selected
                                      ? BoxDecoration(
                                          border: Border.all(
                                            color: const Color(0xFF38BDF8),
                                            width: 2.5,
                                          ),
                                        )
                                      : null,
                                  child: Image.network(
                                    widget.api.thumbUrl(id),
                                    headers: authHeaders,
                                    cacheWidth: 300,
                                    fit: BoxFit.cover,
                                    errorBuilder: (_, __, ___) => Container(
                                      color: const Color(0xFF1E293B),
                                      child: const Icon(Icons.image,
                                          color: Color(0xFF475569)),
                                    ),
                                  ),
                                ),
                                Positioned(
                                  top: 4,
                                  right: 4,
                                  child: Icon(
                                    selected
                                        ? Icons.check_circle
                                        : Icons.radio_button_unchecked,
                                    color: selected
                                        ? const Color(0xFF38BDF8)
                                        : Colors.white70,
                                    size: 20,
                                  ),
                                ),
                              ],
                            ),
                          );
                        },
                      ),
          ),
        ],
      ),
    );
  }
}

class _PhotoPickerSheet extends StatefulWidget {
  final ApiClient api;
  final Set<String> excludeIds;
  final String confirmLabel;

  const _PhotoPickerSheet({
    required this.api,
    required this.excludeIds,
    required this.confirmLabel,
  });

  @override
  State<_PhotoPickerSheet> createState() => _PhotoPickerSheetState();
}

class _PhotoPickerSheetState extends State<_PhotoPickerSheet> {
  final Set<String> _selectedIds = {};
  List<Map<String, dynamic>> _photos = [];
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final list = await widget.api.listPhotos();
      if (mounted) {
        setState(() {
          _photos = list
              .cast<Map<String, dynamic>>()
              .where((p) => !widget.excludeIds.contains(p['id'].toString()))
              .toList();
          _loading = false;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final authHeaders = widget.api.authHeaders();
    return DraggableScrollableSheet(
      initialChildSize: 0.8,
      minChildSize: 0.5,
      maxChildSize: 0.95,
      expand: false,
      builder: (_, scrollCtrl) => Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 10),
            child: Row(
              children: [
                const Text(
                  'Select Photos',
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
                ),
                const Spacer(),
                TextButton(
                  onPressed: () => Navigator.pop(context),
                  child: const Text('Cancel'),
                ),
                FilledButton(
                  onPressed: _selectedIds.isEmpty
                      ? null
                      : () => Navigator.pop(context, _selectedIds.toList()),
                  child: Text('${widget.confirmLabel} (${_selectedIds.length})'),
                ),
              ],
            ),
          ),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _photos.isEmpty
                    ? const Center(child: Text('No more photos available to add.'))
                    : GridView.builder(
                        controller: scrollCtrl,
                        padding: const EdgeInsets.all(6),
                        gridDelegate:
                            const SliverGridDelegateWithFixedCrossAxisCount(
                          crossAxisCount: 3,
                          crossAxisSpacing: 4,
                          mainAxisSpacing: 4,
                        ),
                        itemCount: _photos.length,
                        itemBuilder: (_, idx) {
                          final item = _photos[idx];
                          final id = item['id'].toString();
                          final selected = _selectedIds.contains(id);
                          return GestureDetector(
                            onTap: () => setState(() {
                              if (selected) {
                                _selectedIds.remove(id);
                              } else {
                                _selectedIds.add(id);
                              }
                            }),
                            child: Stack(
                              fit: StackFit.expand,
                              children: [
                                Container(
                                  decoration: selected
                                      ? BoxDecoration(
                                          border: Border.all(
                                            color: const Color(0xFF38BDF8),
                                            width: 2.5,
                                          ),
                                        )
                                      : null,
                                  child: Image.network(
                                    widget.api.thumbUrl(id),
                                    headers: authHeaders,
                                    cacheWidth: 300,
                                    fit: BoxFit.cover,
                                  ),
                                ),
                                Positioned(
                                  top: 4,
                                  right: 4,
                                  child: Icon(
                                    selected
                                        ? Icons.check_circle
                                        : Icons.radio_button_unchecked,
                                    color: selected
                                        ? const Color(0xFF38BDF8)
                                        : Colors.white70,
                                    size: 20,
                                  ),
                                ),
                              ],
                            ),
                          );
                        },
                      ),
          ),
        ],
      ),
    );
  }
}
