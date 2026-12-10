#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(ReelRenderer, NSObject)

RCT_EXTERN_METHOD(render:(NSDictionary *)plan
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

@end
