// The Android side of the tracesift profiler link for NitroUI apps. The protocol and the Hermes sampling profiler
// are in cpp/ProfilerLinkCore.cpp, shared with iOS. This file reads the gate (system properties), asks Kotlin for the
// hello's values and runs the link on its own thread. `TracesiftProfilerModule.kt` starts it from NitroUI's
// `nitroUI.android.activityInitializer`.
#include <TracesiftProfiler/ProfilerLink.h>
#include <TracesiftProfiler/ProfilerLinkCore.hpp>

#include <android/log.h>
#include <jni.h>
#include <sys/system_properties.h>

#include <atomic>
#include <string>
#include <thread>

namespace {

constexpr const char* kTag = "TracesiftProfiler";
constexpr const char* kModuleClass = "com/callstack/tracesift/TracesiftProfilerModule";

std::atomic<bool> sLinked{false};
JavaVM* sVm = nullptr;
jclass sModule = nullptr;
jmethodID sHelloFields = nullptr;

std::string property(const std::string& name) {
  char value[PROP_VALUE_MAX] = {};
  __system_property_get(name.c_str(), value);
  return value;
}

std::string toString(JNIEnv* env, jstring text) {
  if (text == nullptr) return "";
  const char* chars = env->GetStringUTFChars(text, nullptr);
  std::string out = chars ? chars : "";
  if (chars) env->ReleaseStringUTFChars(text, chars);
  return out;
}

// [app, bundle, device, devServer], asked of Kotlin for each connection: the bundle and dev server are only known
// once the app has started.
tracesift::HelloInfo helloInfo(const std::string& packageName) {
  tracesift::HelloInfo info;
  info.app = packageName;
  info.platform = "android";
  info.device = "Android";
  JNIEnv* env = nullptr;
  if (sVm == nullptr) return info;
  if (sVm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) == JNI_EDETACHED) {
    // The link thread never ends, so it stays attached.
    if (sVm->AttachCurrentThread(&env, nullptr) != JNI_OK) return info;
  }
  auto fields = static_cast<jobjectArray>(env->CallStaticObjectMethod(sModule, sHelloFields));
  if (env->ExceptionCheck()) {
    env->ExceptionClear();
    return info;
  }
  if (fields != nullptr && env->GetArrayLength(fields) >= 4) {
    auto at = [&](int index) {
      auto text = static_cast<jstring>(env->GetObjectArrayElement(fields, index));
      std::string out = toString(env, text);
      if (text != nullptr) env->DeleteLocalRef(text);
      return out;
    };
    info.bundle = at(1);
    std::string device = at(2);
    if (!device.empty()) info.device = device;
    info.devServer = at(3);
  }
  if (fields != nullptr) env->DeleteLocalRef(fields);
  return info;
}

} // namespace

bool TracesiftProfilerIsLinked(void) {
  return sLinked.load();
}

extern "C" JNIEXPORT jboolean JNICALL Java_com_callstack_tracesift_TracesiftProfilerModule_nativeStart(
    JNIEnv* env, jobject, jstring packageName, jboolean debugRun) {
  if (sLinked.load()) return JNI_TRUE;
  std::string package = toString(env, packageName);
  std::string key = "debug.tracesift." + package;
  tracesift::gate::Decision decision = tracesift::gate::decide(property(key), property(key + ".port"), debugRun == JNI_TRUE);
  if (!decision.enabled) {
    __android_log_print(ANDROID_LOG_INFO, kTag, "%s", decision.reason.c_str());
    return JNI_FALSE;
  }

  env->GetJavaVM(&sVm);
  jclass local = env->FindClass(kModuleClass);
  if (local == nullptr) {
    env->ExceptionClear();
    return JNI_FALSE;
  }
  sModule = static_cast<jclass>(env->NewGlobalRef(local));
  sHelloFields = env->GetStaticMethodID(sModule, "helloFields", "()[Ljava/lang/String;");
  if (sHelloFields == nullptr) {
    env->ExceptionClear();
    return JNI_FALSE;
  }

  __android_log_print(ANDROID_LOG_INFO, kTag, "profiling enabled by %s; dialling the tracesift CLI on port %d",
                      decision.reason.c_str(), decision.port);
  sLinked.store(true);
  int port = decision.port;
  std::thread([package, port]() {
    // Never freed: the link lives as long as the process.
    auto* core = new tracesift::ProfilerLinkCore(
        [package]() { return helloInfo(package); },
        [](const std::string& message) { __android_log_print(ANDROID_LOG_INFO, kTag, "%s", message.c_str()); });
    core->dialLoop(port);
  }).detach();
  return JNI_TRUE;
}
