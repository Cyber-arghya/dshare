import 'dart:io';
import 'package:flutter/material.dart';
import 'package:path_provider/path_provider.dart';
import '../services/api_client.dart';
import '../services/update_service.dart';
import 'photos_tab.dart';
import 'vault_tab.dart';
import 'wallet_tab.dart';

class HomeShell extends StatefulWidget {
  final ApiClient api;
  final Map<String, dynamic> user;
  final VoidCallback onRefreshProfile;
  final VoidCallback onLogout;

  const HomeShell({
    super.key,
    required this.api,
    required this.user,
    required this.onRefreshProfile,
    required this.onLogout,
  });

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int _tab = 1; // Open Photos tab first like a mobile gallery app
  List<dynamic> _albums = [];

  @override
  void initState() {
    super.initState();
    _loadAlbums();
    _checkUpdatesSilently();
  }

  Future<void> _checkUpdatesSilently() async {
    try {
      final info = await UpdateService().checkForUpdate();
      if (info == null || !mounted) return;
      await showAppUpdateDialog(context, info);
    } catch (_) {}
  }

  Future<void> _clearMediaCache() async {
    PaintingBinding.instance.imageCache.clear();
    PaintingBinding.instance.imageCache.clearLiveImages();
    var freedBytes = 0;
    try {
      final base = await getTemporaryDirectory();
      final dir = Directory('${base.path}/dshare_media_cache');
      if (await dir.exists()) {
        await for (final f in dir.list(recursive: true, followLinks: false)) {
          if (f is File) {
            freedBytes += await f.length();
          }
        }
        await dir.delete(recursive: true);
      }
    } catch (_) {}
    if (!mounted) return;
    final mb = (freedBytes / (1024 * 1024)).toStringAsFixed(1);
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text('Cleared $mb MB image cache')),
    );
  }

  Future<void> _loadAlbums() async {
    try {
      final list = await widget.api.listAlbums();
      if (mounted) setState(() => _albums = list);
    } catch (_) {}
  }

  @override
  Widget build(BuildContext context) {
    final used = (widget.user['storage_used_bytes'] as num?) ?? 0;
    final quota = (widget.user['storage_quota_bytes'] as num?) ?? 0;
    final email = (widget.user['email'] ?? '').toString();
    final isSuspended = widget.user['billing_status'] == 'suspended_unpaid' &&
        widget.user['role'] != 'admin';

    final effectiveTab = isSuspended ? 3 : _tab;

    return Scaffold(
      appBar: AppBar(
        backgroundColor: const Color(0xFF0F172A),
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('Dshare Vault', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
            Text(
              '$email · ${formatBytes(used)} / ${formatBytes(quota)}',
              style: const TextStyle(fontSize: 11, color: Color(0xFF94A3B8)),
            ),
          ],
        ),
        actions: [
          IconButton(
            onPressed: _clearMediaCache,
            icon: const Icon(Icons.cleaning_services_outlined),
            tooltip: 'Clear Image Cache',
          ),
          IconButton(
            onPressed: () async {
              await widget.api.saveToken(null);
              widget.onLogout();
            },
            icon: const Icon(Icons.logout),
            tooltip: 'Sign Out',
          ),
        ],
      ),
      body: isSuspended
          ? WalletTab(
              api: widget.api,
              user: widget.user,
              onProfileChanged: widget.onRefreshProfile,
            )
          : IndexedStack(
              index: effectiveTab,
              children: [
                VaultTab(api: widget.api, onProfileChanged: widget.onRefreshProfile),
                PhotosTab(api: widget.api, onProfileChanged: widget.onRefreshProfile),
                RefreshIndicator(
                  onRefresh: _loadAlbums,
                  child: _albums.isEmpty
                      ? ListView(
                          children: const [
                            SizedBox(height: 120),
                            Center(child: Text('No albums yet.')),
                          ],
                        )
                      : ListView.builder(
                          itemCount: _albums.length,
                          itemBuilder: (_, i) {
                            final a = _albums[i] as Map<String, dynamic>;
                            return ListTile(
                              leading: const Icon(Icons.photo_album, color: Color(0xFF38BDF8)),
                              title: Text((a['title'] ?? 'Album').toString()),
                              subtitle: Text('${a['item_count'] ?? 0} items'),
                            );
                          },
                        ),
                ),
                WalletTab(
                  api: widget.api,
                  user: widget.user,
                  onProfileChanged: widget.onRefreshProfile,
                ),
              ],
            ),
      bottomNavigationBar: isSuspended
          ? null
          : NavigationBar(
              selectedIndex: _tab,
              onDestinationSelected: (i) => setState(() => _tab = i),
              destinations: const [
                NavigationDestination(icon: Icon(Icons.folder), label: 'Vault'),
                NavigationDestination(icon: Icon(Icons.photo), label: 'Photos'),
                NavigationDestination(icon: Icon(Icons.photo_album), label: 'Albums'),
                NavigationDestination(icon: Icon(Icons.account_balance_wallet), label: 'Wallet'),
              ],
            ),
    );
  }
}

Future<void> showAppUpdateDialog(
  BuildContext context,
  AppUpdateInfo info,
) async {
  double? progress;
  String? err;
  var downloading = false;
  await showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, setDlg) => AlertDialog(
        backgroundColor: const Color(0xFF0F172A),
        title: Text('Update Available (v${info.latestVersion})'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Installed: v${info.currentVersion}\nNew: v${info.latestVersion}',
              style: const TextStyle(fontSize: 12, color: Color(0xFF94A3B8)),
            ),
            const SizedBox(height: 10),
            Text(info.releaseNotes, maxLines: 5, overflow: TextOverflow.ellipsis),
            if (downloading) ...[
              const SizedBox(height: 12),
              LinearProgressIndicator(value: progress),
              const SizedBox(height: 4),
              Text(
                progress == null
                    ? 'Downloading APK...'
                    : 'Downloading ${(progress! * 100).toStringAsFixed(0)}%',
                style: const TextStyle(fontSize: 11),
              ),
            ],
            if (err != null) ...[
              const SizedBox(height: 8),
              Text(err!, style: const TextStyle(color: Color(0xFFFDA4AF), fontSize: 12)),
            ],
          ],
        ),
        actions: [
          TextButton(
            onPressed: downloading ? null : () => Navigator.pop(ctx),
            child: const Text('Later'),
          ),
          FilledButton(
            onPressed: downloading
                ? null
                : () async {
                    setDlg(() {
                      downloading = true;
                      err = null;
                    });
                    try {
                      await UpdateService().downloadAndInstallApk(
                        info.apkUrl,
                        onProgress: (p) => setDlg(() => progress = p),
                      );
                      if (ctx.mounted) Navigator.pop(ctx);
                    } catch (e) {
                      setDlg(() {
                        downloading = false;
                        err = e.toString().replaceFirst('Exception: ', '');
                      });
                    }
                  },
            child: const Text('Download & Install'),
          ),
        ],
      ),
    ),
  );
}
