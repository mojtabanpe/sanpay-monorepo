package ir.sanpai.sanpay_mobile

import android.content.Intent
import android.net.Uri
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private var bridge: MethodChannel? = null
    private var pending: String? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        pending = intent.dataString
        bridge = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "sanpay/navigation")
        bridge?.setMethodCallHandler { call, result ->
            when (call.method) {
                "hasWebView" -> {
                    val available = try {
                        if (android.os.Build.VERSION.SDK_INT >= 26) {
                            android.webkit.WebView.getCurrentWebViewPackage() != null
                        } else {
                            android.webkit.WebSettings.getDefaultUserAgent(this).isNotBlank()
                        }
                    } catch (_: RuntimeException) { false }
                    result.success(available)
                }
                "takeLink" -> {
                    result.success(pending)
                    pending = null
                }
                "pay" -> {
                    val uri = Uri.parse(call.arguments as String)
                    if (uri.scheme != "https" || uri.userInfo != null) {
                        result.error("URL", null, null)
                    } else {
                        try {
                            startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
                            result.success(null)
                        } catch (_: RuntimeException) {
                            result.error("BROWSER", null, null)
                        }
                    }
                }
                else -> result.notImplemented()
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        pending = intent.dataString ?: return
        bridge?.invokeMethod("link", null)
    }
}
