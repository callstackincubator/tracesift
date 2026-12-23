// The iOS side of the tracesift profiler link for NitroUI apps. The protocol, the chunked upload and the Hermes
// sampling profiler are in cpp/ProfilerLinkCore.cpp, shared with Android. This file keeps what is iOS only: the
// gate (Info.plist and launch arguments), the hello's values, and the listener on the CoreDevice tunnel.
// NitroUI starts the link through `nitroUI.ios.appInitializer`.
#import <UIKit/UIKit.h>

#include <arpa/inet.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <poll.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <errno.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#include <atomic>
#include <string>

#include <TracesiftProfiler/ProfilerLink.h>
#include <TracesiftProfiler/ProfilerLinkCore.hpp>

static NSString *const kEnabledKey = @"TracesiftProfilingEnabled";
static NSString *const kPortKey = @"TracesiftProfilerPort";
// "listen" makes the app serve on its own loopback instead of dialling out.
static NSString *const kTransportKey = @"TracesiftProfilerTransport";
static const int kDefaultPort = 8089;

/// Where NitroUI loads its JavaScript from, as the app's source URL names it. A Release build embeds
/// `main.hbc` and runs it as app:///main.hbc; a Debug build runs the dev server's app.js when one was passed at
/// launch (`-NitroUIDevServerURL`), and a plain main.js otherwise.
static NSString *DevServerOrigin(void) {
  id value = [NSUserDefaults.standardUserDefaults objectForKey:@"NitroUIDevServerURL"];
  if (![value isKindOfClass:NSString.class] || [value length] == 0) return nil;
  NSString *origin = value;
  while ([origin hasSuffix:@"/"]) origin = [origin substringToIndex:origin.length - 1];
  return origin;
}

static NSString *BundleName(void) {
  NSURL *embedded = [NSBundle.mainBundle.bundleURL URLByAppendingPathComponent:@"main.hbc"];
  if ([NSFileManager.defaultManager fileExistsAtPath:embedded.path]) return @"app:///main.hbc";
  NSString *origin = DevServerOrigin();
  if (origin != nil) return [origin stringByAppendingString:@"/app.js"];
  return @"main.js";
}

@interface TracesiftProfilerLink : NSObject
+ (void)startWithPort:(int)port listen:(BOOL)listen;
@end

@implementation TracesiftProfilerLink

static BOOL sStarted = NO;

+ (tracesift::ProfilerLinkCore &)core {
  static tracesift::ProfilerLinkCore *core = new tracesift::ProfilerLinkCore(
      []() {
        tracesift::HelloInfo info;
        // The link thread has no autorelease pool of its own.
        @autoreleasepool {
          NSString *devServer = DevServerOrigin();
          info.app = (NSBundle.mainBundle.bundleIdentifier ?: @"unknown").UTF8String;
          info.platform = "ios";
          info.bundle = BundleName().UTF8String;
          info.device = (UIDevice.currentDevice.name ?: @"iOS").UTF8String;
          if (devServer != nil) info.devServer = devServer.UTF8String;
        }
        return info;
      },
      [](const std::string &message) { NSLog(@"[TracesiftProfiler] %s", message.c_str()); });
  return *core;
}

+ (void)startWithPort:(int)port listen:(BOOL)listen {
  @synchronized(self) {
    if (sStarted) return;
    sStarted = YES;
  }
  NSThread *thread = [[NSThread alloc] initWithBlock:^{
    if (listen) [self listenLoopWithPort:port];
    else [self loopWithPort:port];
  }];
  thread.name = @"tracesift-profiler";
  thread.qualityOfService = NSQualityOfServiceUtility;
  [thread start];
}

+ (void)loopWithPort:(int)port {
  [self core].dialLoop(port);
}

/// The phone's end of the CoreDevice tunnel: a unique-local (fc00::/7) IPv6 address on a utun interface. nil while no tunnel is up.
+ (BOOL)tunnelAddress:(sockaddr_in6 *)out {
  struct ifaddrs *list = NULL;
  if (getifaddrs(&list) != 0) return NO;
  BOOL found = NO;
  for (struct ifaddrs *entry = list; entry != NULL && !found; entry = entry->ifa_next) {
    if (entry->ifa_addr == NULL || entry->ifa_addr->sa_family != AF_INET6) continue;
    if (strncmp(entry->ifa_name, "utun", 4) != 0 || !(entry->ifa_flags & IFF_UP)) continue;
    const sockaddr_in6 *candidate = (const sockaddr_in6 *)entry->ifa_addr;
    if ((candidate->sin6_addr.s6_addr[0] & 0xfe) != 0xfc) continue;
    *out = *candidate;
    found = YES;
  }
  freeifaddrs(list);
  return found;
}

/// Serve on the tunnel address and take one CLI connection at a time. A
/// connection ends when the CLI goes away, which stops any sampler it left running.
+ (void)listenLoopWithPort:(int)port {
  for (;;) {
    @autoreleasepool {
      sockaddr_in6 address = {};
      if ([self tunnelAddress:&address]) {
        int server = socket(AF_INET6, SOCK_STREAM, 0);
        if (server >= 0) {
          int one = 1;
          setsockopt(server, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
          address.sin6_len = sizeof(address);
          address.sin6_port = htons((uint16_t)port);
          if (bind(server, (sockaddr *)&address, sizeof(address)) == 0 && listen(server, 1) == 0) {
            char text[INET6_ADDRSTRLEN] = {};
            inet_ntop(AF_INET6, &address.sin6_addr, text, sizeof(text));
            NSLog(@"[TracesiftProfiler] listening on [%s]:%d for the CLI over the device tunnel", text, port);
            for (;;) {
              // CoreDevice tears the tunnel down when idle and brings it back under a new address,
              // leaving this socket bound to one that no longer exists.
              pollfd waiting = { server, POLLIN, 0 };
              int ready = poll(&waiting, 1, tracesift::ProfilerLinkCore::kRetrySeconds * 1000);
              if (ready < 0 && errno != EINTR) break;
              if (ready <= 0) {
                sockaddr_in6 current = {};
                if (![self tunnelAddress:&current]
                    || memcmp(&current.sin6_addr, &address.sin6_addr, sizeof(in6_addr)) != 0) {
                  NSLog(@"[TracesiftProfiler] the device tunnel address changed; binding again");
                  break;
                }
                continue;
              }
              int fd = accept(server, NULL, NULL);
              if (fd < 0) break;
              setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
              setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
              [self core].serve(fd);
              close(fd);
              [self core].stopSamplingIfActive();
            }
          }
          close(server);
        }
      }
    }
    // No tunnel yet (cable not in, phone locked) is normal; look again.
    [NSThread sleepForTimeInterval:tracesift::ProfilerLinkCore::kRetrySeconds];
  }
}

@end


static std::atomic<bool> sLinked{false};

bool TracesiftProfilerIsLinked(void) {
  return sLinked.load();
}

void TracesiftProfilerStart(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    NSDictionary *info = NSBundle.mainBundle.infoDictionary;
    // Rules, first match wins: Info.plist false opts out; the launch argument / user default turns it on;
    // Info.plist true (Release via `tracesift profile build`); a Debug run (no embedded bundle, dev server passed).
    id plistFlag = info[kEnabledKey];
    BOOL plistHasFlag = [plistFlag respondsToSelector:@selector(boolValue)];
    if (plistHasFlag && ![plistFlag boolValue]) {
      NSLog(@"[TracesiftProfiler] profiling off: %@ = false in Info.plist", kEnabledKey);
      return;
    }
    NSString *reason = nil;
    id argument = [NSUserDefaults.standardUserDefaults objectForKey:kEnabledKey];
    if ([argument respondsToSelector:@selector(boolValue)] && [argument boolValue]) {
      reason = @"the TracesiftProfilingEnabled launch argument";
    } else if (plistHasFlag) {
      reason = @"TracesiftProfilingEnabled in Info.plist";
    } else {
      NSURL *embedded = [NSBundle.mainBundle.bundleURL URLByAppendingPathComponent:@"main.hbc"];
      if (![NSFileManager.defaultManager fileExistsAtPath:embedded.path] && DevServerOrigin() != nil) {
        reason = @"a Debug run (no embedded main.hbc, NitroUIDevServerURL set)";
      }
    }
    if (reason == nil) return;
    id portValue = info[kPortKey];
    int port = [portValue respondsToSelector:@selector(intValue)] ? [portValue intValue] : kDefaultPort;
    if (port <= 0 || port > 65535) port = kDefaultPort;
    id transport = info[kTransportKey];
    BOOL listen = [transport isKindOfClass:NSString.class] && [transport isEqualToString:@"listen"];
    NSLog(@"[TracesiftProfiler] profiling enabled by %@; %@ on port %d", reason, listen ? @"serving the tracesift CLI" : @"dialling the tracesift CLI", port);
    sLinked.store(true);
    [TracesiftProfilerLink startWithPort:port listen:listen];
  });
}
