#include "bindings/bindings.h"

#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

// ChibaReader has its own selection toolbar for book text, so the system's edit menu is removed
// while reading. It stays while the keyboard is up, so text fields keep Paste and friends.
static BOOL keyboardShown = NO;

@implementation WKWebView (ChibaReaderEditMenu)
- (void)buildMenuWithBuilder:(id<UIMenuBuilder>)builder {
  if (keyboardShown) return;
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

int main(int argc, char *argv[]) {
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
