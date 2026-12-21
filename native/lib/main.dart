import 'dart:async';
import 'dart:ui';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

import 'error_report.dart';
import 'policy.dart';

const site = Site(appFlavor == 'store', String.fromEnvironment('PAYMENT_HOST'));
final reports = Reporter(site);
final failures = ValueNotifier<Issue?>(null);
Uri page = site.start;
void fail(Issue issue) {
  reports.report(issue, page);
  WidgetsBinding.instance.addPostFrameCallback((_) {
    failures.value = issue;
  });
  WidgetsBinding.instance.scheduleFrame();
}

void main() {
  runZonedGuarded(_start, (_, _) => fail(Issue.asyncError));
}

void _start() {
  WidgetsFlutterBinding.ensureInitialized();
  FlutterError.onError = (_) => fail(Issue.flutter);
  PlatformDispatcher.instance.onError = (_, _) {
    fail(Issue.asyncError);
    return true;
  };
  ErrorWidget.builder = (_) => const ColoredBox(color: Colors.white);
  runApp(
    MaterialApp(
      debugShowCheckedModeBanner: false,
      home: Scaffold(
        body: SafeArea(
          child: Directionality(
            textDirection: TextDirection.rtl,
            child: ValueListenableBuilder<Issue?>(
              valueListenable: failures,
              builder: (_, issue, child) => issue == null
                  ? const Shell()
                  : Failure(issue, () => failures.value = null),
            ),
          ),
        ),
      ),
    ),
  );
}

class Failure extends StatelessWidget {
  const Failure(this.issue, this.retry, {super.key});
  final Issue issue;
  final VoidCallback retry;
  @override
  Widget build(BuildContext context) {
    final message = switch (issue) {
      Issue.browser =>
        'مرورگر برای ادامهٔ پرداخت باز نشد. یک مرورگر فعال کنید.',
      Issue.camera =>
        'برای اسکن، دسترسی دوربین را در تنظیمات برنامه فعال کنید.',
      Issue.tls => 'اتصال امن برقرار نشد. ساعت دستگاه را بررسی کنید.',
      Issue.init || Issue.webview =>
        'نمایش صفحه ممکن نیست. WebView سیستم اندروید را به‌روز کنید.',
      Issue.nav => 'این نشانی در برنامه مجاز نیست.',
      _ => 'صفحه باز نشد. اتصال اینترنت را بررسی کنید.',
    };
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(28),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              site.store ? 'صنعت‌پی فروشگاه' : 'صنعت‌پی',
              style: Theme.of(context).textTheme.headlineSmall,
            ),
            const SizedBox(height: 20),
            Text(message, textAlign: TextAlign.center),
            const SizedBox(height: 12),
            SelectableText('کد خطا: SP-${issue.code}'),
            const SizedBox(height: 24),
            FilledButton(onPressed: retry, child: const Text('تلاش دوباره')),
            if (issue == Issue.camera)
              TextButton(
                onPressed: openAppSettings,
                child: const Text('تنظیمات'),
              ),
          ],
        ),
      ),
    );
  }
}

class Shell extends StatefulWidget {
  const Shell({super.key});
  @override
  State<Shell> createState() => _ShellState();
}

class _ShellState extends State<Shell> {
  static const channel = MethodChannel('sanpay/navigation');
  WebViewController? web;
  Timer? timer;
  Uri? loading;
  bool ready = false;
  @override
  void initState() {
    super.initState();
    unawaited(start());
  }

  @override
  void dispose() {
    timer?.cancel();
    channel.setMethodCallHandler(null);
    super.dispose();
  }

  void error(Issue issue) {
    if (mounted) {
      timer?.cancel();
      fail(issue);
    }
  }

  void watch(Uri uri) {
    loading = uri;
    timer?.cancel();
    timer = Timer(const Duration(seconds: 35), () => error(Issue.timeout));
  }

  Future<void> receive({bool initial = false}) async {
    final raw = await channel.invokeMethod<String>('takeLink');
    if (!mounted) return;
    final link = raw == null ? null : Uri.tryParse(raw);
    if (link != null && site.accepts(link)) {
      page = link;
    } else if (!initial) {
      return;
    }
    watch(page);
    await web!.loadRequest(page);
  }

  Future<void> camera(WebViewPermissionRequest request) async {
    try {
      final uri = Uri.tryParse(await web?.currentUrl() ?? '');
      if (mounted &&
          uri != null &&
          site.owns(uri) &&
          request.types.length == 1 &&
          request.types.contains(WebViewPermissionResourceType.camera)) {
        final status = await Permission.camera.request();
        if (mounted &&
            status.isGranted &&
            await web?.currentUrl() == uri.toString()) {
          await request.grant();
          return;
        }
        error(Issue.camera);
      }
    } catch (_) {
      error(Issue.camera);
    }
    await request.deny();
  }

  Future<NavigationDecision> navigate(NavigationRequest request) async {
    final uri = Uri.tryParse(request.url);
    if (uri != null && site.owns(uri)) return NavigationDecision.navigate;
    if (uri != null && request.isMainFrame && site.payment(uri)) {
      try {
        await channel.invokeMethod<void>('pay', uri.toString());
      } catch (_) {
        error(Issue.browser);
      }
    } else if (request.isMainFrame) {
      error(Issue.nav);
    }
    return NavigationDecision.prevent;
  }

  Future<void> start() async {
    watch(page);
    try {
      if (await channel.invokeMethod<bool>('hasWebView') != true) {
        error(Issue.webview);
        return;
      }
      if (!mounted) return;
      final controller = WebViewController(onPermissionRequest: camera);
      web = controller;
      final platform = controller.platform;
      if (platform is AndroidWebViewController) {
        await platform.setMediaPlaybackRequiresUserGesture(false);
        await platform.setAllowFileAccess(false);
        await platform.setAllowContentAccess(false);
      }
      final agent = await controller.getUserAgent();
      await controller.setUserAgent(
        '${agent ?? "Android"} SanpayNative/$nativeVersion',
      );
      await controller.setJavaScriptMode(JavaScriptMode.unrestricted);
      await controller.setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: navigate,
          onPageStarted: (url) {
            final uri = Uri.tryParse(url);
            if (uri == null || !site.owns(uri)) {
              error(Issue.nav);
              return;
            }
            watch(uri);
          },
          onUrlChange: (change) {
            final uri = Uri.tryParse(change.url ?? '');
            if (uri != null &&
                site.owns(uri) &&
                !uri.path.startsWith('/api/')) {
              page = uri;
            }
          },
          onPageFinished: (url) {
            final finished = Uri.tryParse(url);
            // The SPA can replace /home with /login during initial navigation.
            if (!mounted ||
                finished == null ||
                !site.owns(finished) ||
                (finished != loading && finished != page)) {
              return;
            }
            timer?.cancel();
            setState(() => ready = true);
          },
          onHttpError: (e) {
            if (loading != null &&
                e.request?.uri == loading &&
                (e.response?.statusCode ?? 0) >= 400) {
              error(Issue.http);
            }
          },
          onWebResourceError: (e) {
            if (e.isForMainFrame != true) return;
            error(switch (e.errorType) {
              WebResourceErrorType.failedSslHandshake => Issue.tls,
              WebResourceErrorType.timeout => Issue.timeout,
              WebResourceErrorType.webContentProcessTerminated ||
              WebResourceErrorType.webViewInvalidated => Issue.webview,
              _ => Issue.network,
            });
          },
        ),
      );
      if (!mounted) return;
      channel.setMethodCallHandler((call) async {
        if (call.method == 'link') await receive();
      });
      setState(() {});
      await receive(initial: true);
    } catch (_) {
      error(Issue.init);
    }
  }

  @override
  Widget build(BuildContext context) => PopScope<void>(
    canPop: false,
    onPopInvokedWithResult: (didPop, _) async {
      if (didPop) return;
      if (await web?.canGoBack() ?? false) {
        await web!.goBack();
      } else {
        await SystemNavigator.pop();
      }
    },
    child: Stack(
      fit: StackFit.expand,
      children: [
        if (web != null) WebViewWidget(controller: web!),
        if (!ready)
          const ColoredBox(
            color: Colors.white,
            child: Center(child: CircularProgressIndicator()),
          ),
      ],
    ),
  );
}
