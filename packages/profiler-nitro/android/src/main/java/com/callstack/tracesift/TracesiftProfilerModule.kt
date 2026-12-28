package com.callstack.tracesift

import android.content.Context
import android.content.pm.ApplicationInfo
import android.os.Build
import android.util.Log
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitroui.runtime.NitroActivity
import com.margelo.nitroui.runtime.NitroActivityInitializer
import com.margelo.nitroui.runtime.NitroRuntimeLibrary
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Starts the tracesift profiler link at launch, through NitroUI's `nitroUI.android.activityInitializer`.
 * NitroUI calls `onCreate` for every NitroActivity, so a recreated Activity calls it again; the link starts once
 * per process and keeps its socket across recreation.
 *
 * The link is off unless `adb shell setprop debug.tracesift.<package> 1` is set (with the port in
 * `debug.tracesift.<package>.port`) or the app is a Debug run. See ProfilerLinkCore.cpp.
 */
@DoNotStrip
object TracesiftProfilerModule : NitroActivityInitializer {
  private const val TAG = "TracesiftProfiler"
  private const val EMBEDDED_BUNDLE = "main.js"
  private const val DEV_SESSION = "com.margelo.nitro.dev.DevSession"

  private val started = AtomicBoolean(false)
  @Volatile private var appContext: Context? = null

  override fun onCreate(activity: NitroActivity) {
    if (!started.compareAndSet(false, true)) return
    val context = activity.applicationContext
    appContext = context
    try {
      // The initializers can run before libNitroUIRuntime.so is loaded, and the JNI below lives in it.
      NitroRuntimeLibrary.ensureLoaded()
      nativeStart(context.packageName, isDebugRun(context))
    } catch (error: Throwable) {
      Log.w(TAG, "the profiler link could not start: $error")
    }
  }

  /**
   * A Debug run: a debuggable app. Both Debug and Release APKs carry `assets/main.js`, so the bundle cannot tell them
   * apart, and a Release APK is never debuggable.
   */
  private fun isDebugRun(context: Context): Boolean =
    (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0

  /** The dev server NitroUI loaded the app from, without a trailing slash. Null in Release, which has no dev tools. */
  private fun devServer(): String? = try {
    // `internal var serverURL` of the Debug-only dev client; reflection keeps this module independent of it.
    val field = Class.forName(DEV_SESSION).getDeclaredField("serverURL")
    field.isAccessible = true
    (field.get(null) as? String)?.trimEnd('/')?.takeIf { it.isNotEmpty() }
  } catch (_: Throwable) {
    null
  }

  /** `[app, bundle, device, devServer]` for the hello. Called from the link thread for each connection. */
  @JvmStatic
  @DoNotStrip
  fun helloFields(): Array<String> {
    val context = appContext
    val devServer = devServer()
    val bundle = when {
      devServer != null -> "$devServer/app.js"
      else -> EMBEDDED_BUNDLE
    }
    val device = listOf(Build.MANUFACTURER, Build.MODEL).filter { !it.isNullOrBlank() }.joinToString(" ")
    return arrayOf(context?.packageName ?: "unknown", bundle, device, devServer ?: "")
  }

  /** Reads the gate and starts the link thread. False when the gate is closed. */
  private external fun nativeStart(packageName: String, debugRun: Boolean): Boolean
}
