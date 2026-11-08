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
