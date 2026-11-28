#include "bindings/bindings.h"

#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

// ChibaReader has its own selection toolbar for book text, so the system's edit menu is removed
// while reading. It stays while the keyboard is up or a text field is focused (e.g. hardware
// keyboard on iPad), so text fields keep Paste and friends.
static BOOL keyboardShown = NO;
static BOOL editingText = NO;
static const void *kChibaEditingRegistered = &kChibaEditingRegistered;

@interface ChibaEditingHandler : NSObject <WKScriptMessageHandler>
+ (instancetype)shared;
@end

@implementation ChibaEditingHandler
+ (instancetype)shared {
  static ChibaEditingHandler *instance;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    instance = [[ChibaEditingHandler alloc] init];
  });
  return instance;
}
- (void)userContentController:(WKUserContentController *)userContentController
      didReceiveScriptMessage:(WKScriptMessage *)message {
  if ([message.body respondsToSelector:@selector(boolValue)]) {
    editingText = [message.body boolValue];
  }
}
@end

@implementation WKWebView (ChibaReaderEditMenu)
+ (void)load {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    Class cls = [WKWebView class];
    SEL origSel = @selector(didMoveToWindow);
    SEL swizSel = @selector(chiba_didMoveToWindow);
    Method orig = class_getInstanceMethod(cls, origSel);
    Method swiz = class_getInstanceMethod(cls, swizSel);
    if (orig && swiz) {
      if (class_addMethod(cls, origSel, method_getImplementation(swiz), method_getTypeEncoding(swiz))) {
        class_replaceMethod(cls, swizSel, method_getImplementation(orig), method_getTypeEncoding(orig));
      } else {
        method_exchangeImplementations(orig, swiz);
      }
    }
  });
}

- (void)chiba_didMoveToWindow {
  [self chiba_didMoveToWindow];
  if (self.window && !objc_getAssociatedObject(self, kChibaEditingRegistered)) {
    objc_setAssociatedObject(self, kChibaEditingRegistered, @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [self.configuration.userContentController removeScriptMessageHandlerForName:@"chibaEditing"];
    [self.configuration.userContentController addScriptMessageHandler:[ChibaEditingHandler shared]
                                                                name:@"chibaEditing"];
  }
}

- (void)buildMenuWithBuilder:(id<UIMenuBuilder>)builder {
  if (keyboardShown || editingText) return;
  for (UIMenuIdentifier menu in @[
         UIMenuStandardEdit, UIMenuLookup, UIMenuShare, UIMenuReplace, UIMenuSpelling,
         UIMenuSpeech, UIMenuLearn, UIMenuFormat, UIMenuTextStyle,
       ]) {
    [builder removeMenuForIdentifier:menu];
  }
}
@end

// Keyboard shortcuts, shown when ⌘ is held. Each one runs the same command as the toolbar button.
@implementation WKWebView (ChibaReaderKeys)
- (NSArray<UIKeyCommand *> *)keyCommands {
  static NSArray<UIKeyCommand *> *commands;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    NSArray *table = @[
      @[ @"Find in Book", @"f", @"search" ], @[ @"Bookmark This Page", @"b", @"bookmark" ],
      @[ @"Typography", @"t", @"typography" ], @[ @"Settings", @",", @"settings" ],
      @[ @"Larger Text", @"=", @"bigger" ], @[ @"Smaller Text", @"-", @"smaller" ],
      @[ @"Import Books", @"o", @"open" ], @[ @"Back", @"[", @"back" ],
    ];
    NSMutableArray *built = [NSMutableArray array];
    for (NSArray *row in table) {
      [built addObject:[UIKeyCommand commandWithTitle:row[0]
                                                image:nil
                                               action:@selector(chibaCommand:)
                                                input:row[1]
                                        modifierFlags:UIKeyModifierCommand
                                         propertyList:row[2]]];
    }
    commands = [built copy];
  });
  return commands;
}
- (void)chibaCommand:(UIKeyCommand *)sender {
  NSString *call = [NSString stringWithFormat:@"window.__chibaCommand?.('%@')", sender.propertyList];
  [self evaluateJavaScript:call completionHandler:nil];
}
@end

extern "C" {
void chiba_store_register(void (*init_fn)(void (*)(bool)),
                          bool (*is_pro_fn)(void),
                          void (*present_fn)(void),
                          void (*restore_fn)(void (*)(int32_t, const char *)));
void chiba_store_init(void (*callback)(bool));
bool chiba_store_is_pro(void);
void chiba_store_present_paywall(void);
void chiba_store_restore(void (*callback)(int32_t, const char *));
}

int main(int argc, char *argv[]) {
  chiba_store_register(chiba_store_init, chiba_store_is_pro,
                       chiba_store_present_paywall, chiba_store_restore);
  NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
  [center addObserverForName:UIKeyboardWillShowNotification object:nil queue:nil usingBlock:^(NSNotification *n) {
    keyboardShown = YES;
  }];
  [center addObserverForName:UIKeyboardWillHideNotification object:nil queue:nil usingBlock:^(NSNotification *n) {
    keyboardShown = NO;
  }];
	ffi::start_app();
	return 0;
}
