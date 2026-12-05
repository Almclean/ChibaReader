#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>
#import <TargetConditionals.h>
#if TARGET_OS_IOS
#import <MediaPlayer/MediaPlayer.h>
#import <UIKit/UIKit.h>
#endif
#import <objc/runtime.h>

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef void (*ChibaSpeechDoneCallback)(void *ctx);
typedef void (*ChibaSpeechRemoteCallback)(const char *action);
typedef void (*ChibaSpeechProgressCallback)(uint64_t queue_id, int32_t index, bool paused);

static ChibaSpeechRemoteCallback gRemoteCallback = NULL;
static ChibaSpeechProgressCallback gProgressCallback = NULL;
static const void *kUttEpochKey = &kUttEpochKey;
static const void *kUttIndexKey = &kUttIndexKey;

@interface ChibaSpeechController : NSObject <AVSpeechSynthesizerDelegate>
@property(nonatomic, strong) AVSpeechSynthesizer *synthesizer;
@property(nonatomic, assign, nullable) ChibaSpeechDoneCallback pendingDoneCb;
@property(nonatomic, assign, nullable) void *pendingDoneCtx;
#if TARGET_OS_IOS
@property(nonatomic, assign) BOOL sessionActive;
@property(nonatomic, assign) BOOL commandsConfigured;
@property(nonatomic, assign) BOOL commandsEnabled;
@property(nonatomic, copy, nullable) NSString *cachedCoverPath;
@property(nonatomic, strong, nullable) MPMediaItemArtwork *cachedArtwork;
@property(nonatomic, copy, nullable) NSDictionary *lastNowPlayingInfo;
@property(nonatomic, assign) BOOL wasPlayingBeforeInterruption;
#endif

@property(nonatomic, assign) uint64_t queueId;
@property(nonatomic, assign) uint64_t speakEpoch;
@property(nonatomic, copy, nullable) NSArray<NSString *> *queueItems;
@property(nonatomic, assign) NSInteger currentIndex;
@property(nonatomic, assign) NSInteger nextEnqueueIndex;
@property(nonatomic, assign) NSInteger inFlightCount;
@property(nonatomic, assign) BOOL queuePaused;
@property(nonatomic, copy, nullable) NSString *queueLang;
@property(nonatomic, copy, nullable) NSString *queueVoiceId;
@property(nonatomic, assign) float queueRate;
@property(nonatomic, assign) double displayRate;
@end

@implementation ChibaSpeechController

+ (instancetype)shared {
  static ChibaSpeechController *instance;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    instance = [[ChibaSpeechController alloc] init];
  });
  return instance;
}

- (instancetype)init {
  self = [super init];
  if (self) {
    _synthesizer = [[AVSpeechSynthesizer alloc] init];
    _synthesizer.delegate = self;
    _currentIndex = -1;
    _queueRate = AVSpeechUtteranceDefaultSpeechRate;
    _displayRate = 1.0;
#if TARGET_OS_IOS
    _synthesizer.usesApplicationAudioSession = YES;
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center addObserver:self
               selector:@selector(handleInterruption:)
                   name:AVAudioSessionInterruptionNotification
                 object:nil];
    [center addObserver:self
               selector:@selector(handleRouteChange:)
                   name:AVAudioSessionRouteChangeNotification
                 object:nil];
#endif
  }
  return self;
}

- (void)emitRemote:(const char *)action {
  ChibaSpeechRemoteCallback cb = gRemoteCallback;
  if (cb && action) {
    cb(action);
  }
}

- (void)emitProgress {
  ChibaSpeechProgressCallback cb = gProgressCallback;
  if (cb && self.queueId != 0) {
    cb(self.queueId, (int32_t)self.currentIndex, self.queuePaused);
  }
}

#if TARGET_OS_IOS
- (void)activateAudioSession {
  AVAudioSession *session = [AVAudioSession sharedInstance];
  [session setCategory:AVAudioSessionCategoryPlayback
                  mode:AVAudioSessionModeDefault
               options:0
                 error:nil];
  [session setActive:YES error:nil];
  self.sessionActive = YES;
}

- (void)deactivateAudioSession {
  if (!self.sessionActive) return;
  self.sessionActive = NO;
  [[AVAudioSession sharedInstance]
        setActive:NO
      withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation
            error:nil];
}

- (void)updateNowPlayingRate {
  if (!self.lastNowPlayingInfo) return;
  NSMutableDictionary *info = [self.lastNowPlayingInfo mutableCopy];
  BOOL playing = !self.queuePaused && self.queueItems.count > 0;
  double rate = self.displayRate > 0 ? self.displayRate : 1.0;
  info[MPNowPlayingInfoPropertyPlaybackRate] = playing ? @(rate) : @(0.0);
  self.lastNowPlayingInfo = info;
  [MPNowPlayingInfoCenter defaultCenter].nowPlayingInfo = info;
}

- (void)handleInterruption:(NSNotification *)note {
  NSNumber *typeVal = note.userInfo[AVAudioSessionInterruptionTypeKey];
  if (!typeVal) return;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
  AVAudioSessionInterruptionType type =
      (AVAudioSessionInterruptionType)[typeVal unsignedIntegerValue];
  if (type == AVAudioSessionInterruptionTypeBegan) {
    if (self.queueItems.count > 0 && !self.queuePaused) {
      self.wasPlayingBeforeInterruption = YES;
      [self pauseNative];
    } else {
      [self emitRemote:"pause"];
    }
  } else if (type == AVAudioSessionInterruptionTypeEnded) {
    NSNumber *optVal = note.userInfo[AVAudioSessionInterruptionOptionKey];
    BOOL shouldResume =
        optVal && (((AVAudioSessionInterruptionOptions)[optVal unsignedIntegerValue] &
                    AVAudioSessionInterruptionOptionShouldResume) != 0);
    if (shouldResume && self.wasPlayingBeforeInterruption) {
      self.wasPlayingBeforeInterruption = NO;
      [self resumeNative];
    } else {
      self.wasPlayingBeforeInterruption = NO;
    }
  }
#pragma clang diagnostic pop
}

- (void)handleRouteChange:(NSNotification *)note {
  NSNumber *reasonVal = note.userInfo[AVAudioSessionRouteChangeReasonKey];
  if (!reasonVal) return;
  if ((AVAudioSessionRouteChangeReason)[reasonVal unsignedIntegerValue] ==
      AVAudioSessionRouteChangeReasonOldDeviceUnavailable) {
    if (self.queueItems.count > 0) {
      [self pauseNative];
    } else {
      [self emitRemote:"pause"];
    }
  }
}

- (void)configureRemoteCommandsIfNeeded {
  if (self.commandsConfigured) return;
  self.commandsConfigured = YES;
  MPRemoteCommandCenter *center = [MPRemoteCommandCenter sharedCommandCenter];
  __weak typeof(self) weakSelf = self;
  [center.playCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *e) {
    (void)e;
    if (weakSelf.queueItems.count > 0) {
      [weakSelf resumeNative];
    } else {
      [weakSelf emitRemote:"play"];
    }
    return MPRemoteCommandHandlerStatusSuccess;
  }];
  [center.pauseCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *e) {
    (void)e;
    if (weakSelf.queueItems.count > 0) {
      [weakSelf pauseNative];
    } else {
      [weakSelf emitRemote:"pause"];
    }
    return MPRemoteCommandHandlerStatusSuccess;
  }];
  [center.togglePlayPauseCommand
      addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *e) {
        (void)e;
        if (weakSelf.queueItems.count > 0) {
          if (weakSelf.queuePaused) {
            [weakSelf resumeNative];
          } else {
            [weakSelf pauseNative];
          }
        } else {
          [weakSelf emitRemote:"toggle"];
        }
        return MPRemoteCommandHandlerStatusSuccess;
      }];
  [center.nextTrackCommand
      addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *e) {
        (void)e;
        if (weakSelf.queueItems.count > 0) {
          [weakSelf seekNative:1];
        } else {
          [weakSelf emitRemote:"next"];
        }
        return MPRemoteCommandHandlerStatusSuccess;
      }];
  [center.previousTrackCommand
      addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *e) {
        (void)e;
        if (weakSelf.queueItems.count > 0) {
          [weakSelf seekNative:-1];
        } else {
          [weakSelf emitRemote:"prev"];
        }
        return MPRemoteCommandHandlerStatusSuccess;
      }];
}

- (void)setRemoteCommandsEnabled:(BOOL)enabled {
  [self configureRemoteCommandsIfNeeded];
  if (self.commandsEnabled == enabled) return;
  self.commandsEnabled = enabled;
  MPRemoteCommandCenter *center = [MPRemoteCommandCenter sharedCommandCenter];
  center.playCommand.enabled = enabled;
  center.pauseCommand.enabled = enabled;
  center.togglePlayPauseCommand.enabled = enabled;
  center.nextTrackCommand.enabled = enabled;
  center.previousTrackCommand.enabled = enabled;
}
#endif

- (void)resolvePending {
  ChibaSpeechDoneCallback cb = self.pendingDoneCb;
  void *ctx = self.pendingDoneCtx;
  self.pendingDoneCb = NULL;
  self.pendingDoneCtx = NULL;
  if (cb) {
    cb(ctx);
  }
}

- (void)enqueueIndex:(NSInteger)idx epoch:(uint64_t)epoch {
  if (idx < 0 || idx >= (NSInteger)self.queueItems.count) return;
  NSString *text = self.queueItems[idx];
  AVSpeechUtterance *utterance = [AVSpeechUtterance speechUtteranceWithString:text];

  AVSpeechSynthesisVoice *voice = nil;
  if (self.queueVoiceId.length > 0) {
    voice = [AVSpeechSynthesisVoice voiceWithIdentifier:self.queueVoiceId];
  }
  if (!voice && self.queueLang.length > 0) {
    voice = [AVSpeechSynthesisVoice voiceWithLanguage:self.queueLang];
  }
  if (voice) {
    utterance.voice = voice;
  }

  float minRate = AVSpeechUtteranceMinimumSpeechRate;
  float maxRate = AVSpeechUtteranceMaximumSpeechRate;
  float clamped =
      self.queueRate < minRate ? minRate : (self.queueRate > maxRate ? maxRate : self.queueRate);
  utterance.rate = clamped;
  utterance.postUtteranceDelay = 0.05;

  objc_setAssociatedObject(utterance, kUttEpochKey, @(epoch), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  objc_setAssociatedObject(utterance, kUttIndexKey, @(idx), OBJC_ASSOCIATION_RETAIN_NONATOMIC);

  self.inFlightCount += 1;
  [self.synthesizer speakUtterance:utterance];
}

- (void)fillLookahead {
  while (!self.queuePaused && self.queueItems.count > 0 && self.inFlightCount < 2 &&
         self.nextEnqueueIndex < (NSInteger)self.queueItems.count) {
    [self enqueueIndex:self.nextEnqueueIndex++ epoch:self.speakEpoch];
  }
}

- (void)startFromIndex:(NSInteger)idx {
  if (self.queueItems.count == 0) return;
  NSInteger maxIdx = (NSInteger)self.queueItems.count - 1;
  NSInteger clamped = idx < 0 ? 0 : (idx > maxIdx ? maxIdx : idx);

  self.currentIndex = clamped;
  self.queuePaused = NO;
  self.speakEpoch += 1;
  self.inFlightCount = 0;

#if TARGET_OS_IOS
  [self activateAudioSession];
#endif
  [self.synthesizer stopSpeakingAtBoundary:AVSpeechBoundaryImmediate];

  self.nextEnqueueIndex = clamped;
  [self fillLookahead];
#if TARGET_OS_IOS
  [self updateNowPlayingRate];
#endif
  [self emitProgress];
}

- (void)pauseNative {
  if (self.queueItems.count == 0 || self.queuePaused) return;
  self.queuePaused = YES;
  self.speakEpoch += 1;
  self.inFlightCount = 0;
  [self.synthesizer stopSpeakingAtBoundary:AVSpeechBoundaryImmediate];
#if TARGET_OS_IOS
  [self updateNowPlayingRate];
#endif
  [self emitProgress];
}

- (void)resumeNative {
  if (self.queueItems.count == 0 || !self.queuePaused) return;
  [self startFromIndex:MAX(0, self.currentIndex)];
}

- (void)seekNative:(NSInteger)delta {
  if (self.queueItems.count == 0) return;
  NSInteger base = self.currentIndex >= 0 ? self.currentIndex : 0;
  NSInteger target = base + delta;
  if (target >= (NSInteger)self.queueItems.count) {
    [self clearQueueAndResolve];
    [self.synthesizer stopSpeakingAtBoundary:AVSpeechBoundaryImmediate];
    return;
  }
  [self startFromIndex:MAX(0, target)];
}

- (void)clearQueueAndResolve {
  self.speakEpoch += 1;
  self.inFlightCount = 0;
  self.queueItems = nil;
  self.currentIndex = -1;
  self.nextEnqueueIndex = 0;
  self.queuePaused = NO;
#if TARGET_OS_IOS
  self.wasPlayingBeforeInterruption = NO;
#endif
  self.queueId = 0;
  [self resolvePending];
}

- (void)speechSynthesizer:(AVSpeechSynthesizer *)synthesizer
    didStartSpeechUtterance:(AVSpeechUtterance *)utterance {
  (void)synthesizer;
  NSNumber *epochNum = objc_getAssociatedObject(utterance, kUttEpochKey);
  if (!epochNum || epochNum.unsignedLongLongValue != self.speakEpoch) return;
  NSNumber *idxNum = objc_getAssociatedObject(utterance, kUttIndexKey);
  if (idxNum) {
    self.currentIndex = idxNum.integerValue;
  }
  [self emitProgress];
}

- (void)speechSynthesizer:(AVSpeechSynthesizer *)synthesizer
    didFinishSpeechUtterance:(AVSpeechUtterance *)utterance {
  (void)synthesizer;
  NSNumber *epochNum = objc_getAssociatedObject(utterance, kUttEpochKey);
  if (!epochNum || epochNum.unsignedLongLongValue != self.speakEpoch) return;
  self.inFlightCount = MAX(0, self.inFlightCount - 1);
  if (!self.queuePaused) {
    if (self.nextEnqueueIndex < (NSInteger)self.queueItems.count) {
      [self fillLookahead];
    } else if (self.inFlightCount == 0) {
      [self clearQueueAndResolve];
    }
  }
}

- (void)speechSynthesizer:(AVSpeechSynthesizer *)synthesizer
    didCancelSpeechUtterance:(AVSpeechUtterance *)utterance {
  (void)synthesizer;
  NSNumber *epochNum = objc_getAssociatedObject(utterance, kUttEpochKey);
  if (!epochNum || epochNum.unsignedLongLongValue != self.speakEpoch) return;
  self.inFlightCount = MAX(0, self.inFlightCount - 1);
  if (self.inFlightCount == 0 && !self.queuePaused && self.queueItems.count > 0) {
    self.queuePaused = YES;
#if TARGET_OS_IOS
    [self updateNowPlayingRate];
#endif
    [self emitProgress];
  }
}

@end

static NSString *chibaNormalizeLang(NSString *lang) {
  return [[lang stringByReplacingOccurrencesOfString:@"_" withString:@"-"] lowercaseString];
}

char *chiba_apple_tts_voices_json(void) {
  @autoreleasepool {
    NSArray<AVSpeechSynthesisVoice *> *all = [AVSpeechSynthesisVoice speechVoices];
    NSString *preferred =
        chibaNormalizeLang(NSLocale.preferredLanguages.firstObject ?: @"en-US");
    NSMutableArray<NSDictionary *> *out = [NSMutableArray arrayWithCapacity:all.count];

    for (AVSpeechSynthesisVoice *v in all) {
      if (@available(iOS 17.0, macOS 14.0, *)) {
        if ((v.voiceTraits & AVSpeechSynthesisVoiceTraitIsNoveltyVoice) != 0) {
          continue;
        }
      }
      int quality = 0;
      NSString *displayName = v.name ?: @"Voice";
      if (@available(iOS 16.0, macOS 13.0, *)) {
        if (v.quality == AVSpeechSynthesisVoiceQualityPremium) {
          quality = 2;
          if (![displayName localizedCaseInsensitiveContainsString:@"Premium"]) {
            displayName = [displayName stringByAppendingString:@" (Premium)"];
          }
        } else if (v.quality == AVSpeechSynthesisVoiceQualityEnhanced) {
          quality = 1;
          if (![displayName localizedCaseInsensitiveContainsString:@"Enhanced"]) {
            displayName = [displayName stringByAppendingString:@" (Enhanced)"];
          }
        }
      } else if (v.quality == AVSpeechSynthesisVoiceQualityEnhanced) {
        quality = 1;
        if (![displayName localizedCaseInsensitiveContainsString:@"Enhanced"]) {
          displayName = [displayName stringByAppendingString:@" (Enhanced)"];
        }
      }

      NSString *langNorm = chibaNormalizeLang(v.language ?: @"");
      AVSpeechSynthesisVoice *langDefault = [AVSpeechSynthesisVoice voiceWithLanguage:v.language];
      BOOL isDefault = [langNorm isEqualToString:preferred] ||
                       (langDefault && [langDefault.identifier isEqualToString:v.identifier]);

      [out addObject:@{
        @"id" : v.identifier ?: @"",
        @"name" : displayName,
        @"lang" : v.language ?: @"",
        @"quality" : @(quality),
        @"default" : @(isDefault),
      }];
    }

    NSData *data = [NSJSONSerialization dataWithJSONObject:out options:0 error:nil];
    if (!data) {
      return strdup("[]");
    }
    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    return strdup(json ? json.UTF8String : "[]");
  }
}

void chiba_apple_tts_free_str(char *s) {
  free(s);
}

void chiba_apple_tts_set_remote_callback(ChibaSpeechRemoteCallback cb) {
  gRemoteCallback = cb;
}

void chiba_apple_tts_set_progress_callback(ChibaSpeechProgressCallback cb) {
  gProgressCallback = cb;
}

void chiba_apple_tts_rate_bounds(float *out_min, float *out_default, float *out_max) {
  if (out_min) *out_min = AVSpeechUtteranceMinimumSpeechRate;
  if (out_default) *out_default = AVSpeechUtteranceDefaultSpeechRate;
  if (out_max) *out_max = AVSpeechUtteranceMaximumSpeechRate;
}

void chiba_apple_tts_speak_queue(
    uint64_t queue_id,
    const char *items_json,
    const char *lang,
    const char *voice_id,
    float av_rate,
    double display_rate,
    ChibaSpeechDoneCallback done_cb,
    void *ctx) {
  NSString *nsJson = items_json ? [NSString stringWithUTF8String:items_json] : @"[]";
  NSString *nsLang = lang ? [NSString stringWithUTF8String:lang] : nil;
  NSString *nsVoiceId = voice_id ? [NSString stringWithUTF8String:voice_id] : nil;

  dispatch_async(dispatch_get_main_queue(), ^{
    ChibaSpeechController *ctrl = [ChibaSpeechController shared];
    [ctrl clearQueueAndResolve];

    NSData *data = [nsJson dataUsingEncoding:NSUTF8StringEncoding];
    id parsed =
        data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
    NSMutableArray<NSString *> *items = [NSMutableArray array];
    if ([parsed isKindOfClass:[NSArray class]]) {
      for (id entry in (NSArray *)parsed) {
        if ([entry isKindOfClass:[NSString class]] && [(NSString *)entry length] > 0) {
          [items addObject:(NSString *)entry];
        }
      }
    }

    if (items.count == 0) {
      [ctrl.synthesizer stopSpeakingAtBoundary:AVSpeechBoundaryImmediate];
      if (done_cb) done_cb(ctx);
      return;
    }

    ctrl.queueId = queue_id;
    ctrl.queueItems = items;
    ctrl.queueLang = nsLang;
    ctrl.queueVoiceId = nsVoiceId;
    ctrl.queueRate = av_rate;
    ctrl.displayRate = display_rate;
    ctrl.pendingDoneCb = done_cb;
    ctrl.pendingDoneCtx = ctx;
    [ctrl startFromIndex:0];
  });
}

void chiba_apple_tts_speak(
    const char *text,
    const char *lang,
    const char *voice_id,
    float av_rate,
    ChibaSpeechDoneCallback done_cb,
    void *ctx) {
  NSString *nsText = text ? [NSString stringWithUTF8String:text] : @"";
  NSArray<NSString *> *arr = nsText.length > 0 ? @[ nsText ] : @[];
  NSData *data = [NSJSONSerialization dataWithJSONObject:arr options:0 error:nil];
  NSString *json =
      data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : @"[]";
  chiba_apple_tts_speak_queue(0, json.UTF8String, lang, voice_id, av_rate, 1.0, done_cb, ctx);
}

void chiba_apple_tts_pause(void) {
  dispatch_async(dispatch_get_main_queue(), ^{
    [[ChibaSpeechController shared] pauseNative];
  });
}

void chiba_apple_tts_resume(void) {
  dispatch_async(dispatch_get_main_queue(), ^{
    [[ChibaSpeechController shared] resumeNative];
  });
}

void chiba_apple_tts_seek(int32_t delta) {
  dispatch_async(dispatch_get_main_queue(), ^{
    [[ChibaSpeechController shared] seekNative:delta];
  });
}

void chiba_apple_tts_set_prefs(
    const char *lang, const char *voice_id, float av_rate, double display_rate) {
  NSString *nsLang = lang ? [NSString stringWithUTF8String:lang] : nil;
  NSString *nsVoiceId = voice_id ? [NSString stringWithUTF8String:voice_id] : nil;
  dispatch_async(dispatch_get_main_queue(), ^{
    ChibaSpeechController *ctrl = [ChibaSpeechController shared];
    ctrl.queueLang = nsLang;
    ctrl.queueVoiceId = nsVoiceId;
    ctrl.queueRate = av_rate;
    ctrl.displayRate = display_rate;
    if (ctrl.queueItems.count > 0 && !ctrl.queuePaused) {
      [ctrl startFromIndex:MAX(0, ctrl.currentIndex)];
    } else {
#if TARGET_OS_IOS
      [ctrl updateNowPlayingRate];
#endif
    }
  });
}

void chiba_apple_tts_stop(void) {
  dispatch_async(dispatch_get_main_queue(), ^{
    ChibaSpeechController *ctrl = [ChibaSpeechController shared];
    [ctrl clearQueueAndResolve];
    [ctrl.synthesizer stopSpeakingAtBoundary:AVSpeechBoundaryImmediate];
  });
}

void chiba_apple_tts_state(
    uint64_t *out_queue_id, int32_t *out_index, bool *out_paused, bool *out_active) {
  void (^readState)(void) = ^{
    ChibaSpeechController *ctrl = [ChibaSpeechController shared];
    if (out_queue_id) *out_queue_id = ctrl.queueId;
    if (out_index) *out_index = (int32_t)ctrl.currentIndex;
    if (out_paused) *out_paused = ctrl.queuePaused ? true : false;
    if (out_active) *out_active = ctrl.queueItems.count > 0 ? true : false;
  };
  if ([NSThread isMainThread]) {
    readState();
  } else {
    dispatch_sync(dispatch_get_main_queue(), readState);
  }
}

void chiba_apple_tts_now_playing(
    const char *title,
    const char *author,
    const char *cover_path,
    bool playing,
    double rate) {
#if TARGET_OS_IOS
  NSString *nsTitle = title ? [NSString stringWithUTF8String:title] : nil;
  NSString *nsAuthor = author ? [NSString stringWithUTF8String:author] : nil;
  NSString *nsCover = cover_path ? [NSString stringWithUTF8String:cover_path] : nil;

  dispatch_async(dispatch_get_main_queue(), ^{
    ChibaSpeechController *ctrl = [ChibaSpeechController shared];
    MPNowPlayingInfoCenter *center = [MPNowPlayingInfoCenter defaultCenter];
    if (!nsTitle) {
      ctrl.lastNowPlayingInfo = nil;
      center.nowPlayingInfo = nil;
      [ctrl setRemoteCommandsEnabled:NO];
      [ctrl deactivateAudioSession];
      return;
    }

    [ctrl activateAudioSession];
    [ctrl setRemoteCommandsEnabled:YES];

    NSMutableDictionary *info = [NSMutableDictionary dictionary];
    info[MPMediaItemPropertyTitle] = nsTitle;
    if (nsAuthor.length > 0) {
      info[MPMediaItemPropertyArtist] = nsAuthor;
    }
    ctrl.displayRate = rate > 0 ? rate : 1.0;
    BOOL effectivePlaying =
        ctrl.queueItems.count > 0 ? !ctrl.queuePaused : (playing ? YES : NO);
    info[MPNowPlayingInfoPropertyPlaybackRate] =
        effectivePlaying ? @(ctrl.displayRate) : @(0.0);

    if (nsCover.length > 0) {
      if (![ctrl.cachedCoverPath isEqualToString:nsCover]) {
        UIImage *img = [UIImage imageWithContentsOfFile:nsCover];
        ctrl.cachedCoverPath = nsCover;
        if (img) {
          ctrl.cachedArtwork =
              [[MPMediaItemArtwork alloc] initWithBoundsSize:img.size
                                              requestHandler:^UIImage *_Nonnull(CGSize size) {
                                                (void)size;
                                                return img;
                                              }];
        } else {
          ctrl.cachedArtwork = nil;
        }
      }
      if (ctrl.cachedArtwork) {
        info[MPMediaItemPropertyArtwork] = ctrl.cachedArtwork;
      }
    }

    ctrl.lastNowPlayingInfo = [info copy];
    center.nowPlayingInfo = info;
  });
#else
  (void)title;
  (void)author;
  (void)cover_path;
  (void)playing;
  (void)rate;
#endif
}
