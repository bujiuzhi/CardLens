#import <Foundation/Foundation.h>
#import <Vision/Vision.h>
#import <CoreText/CoreText.h>

// 级牌是橙色单字，系统 OCR 易混淆 6/9。用系统粗体字实时生成参考字形，不保存用户牌面。
#define SIDE 24
typedef struct { unsigned char pixels[SIDE*SIDE]; } Glyph;
static BOOL normalize(const unsigned char *mask, int w, int h, Glyph *out) {
    int l=w,t=h,r=-1,b=-1;
    for (int y=0;y<h;y++) for(int x=0;x<w;x++) if(mask[y*w+x]>100) {
        l=MIN(l,x); r=MAX(r,x); t=MIN(t,y); b=MAX(b,y);
    }
    if (b-t<h/4 || r-l<3) return NO;
    for(int y=0;y<SIDE;y++) for(int x=0;x<SIDE;x++) {
        int v=t+(2*y+1)*(b-t+1)/(2*SIDE);
        int u=l+(2*x+1)*(r-l+1)/(2*SIDE);
        out->pixels[y*SIDE+x]=mask[v*w+u]>100;
    }
    return YES;
}
static int badgeRank(const unsigned char *rgb,int w,int h) {
    static Glyph refs[3][13];
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        NSArray *ranks=@[@"2",@"A",@"K",@"Q",@"J",@"10",@"9",@"8",@"7",@"6",@"5",@"4",@"3"];
        CGColorSpaceRef gray=CGColorSpaceCreateDeviceGray();
        for(int j=0;j<3;j++) {
            CTFontRef font=j==0 ? CTFontCreateUIFontForLanguage(kCTFontUIFontEmphasizedSystem,60,NULL)
                : CTFontCreateWithName(j==1?CFSTR("HelveticaNeue-Bold"):CFSTR("Arial-BoldMT"),60,NULL);
            for(int i=0;i<13;i++) {
                unsigned char buf[96*96]={0};
                CGContextRef ctx=CGBitmapContextCreate(buf,96,96,8,96,gray,(CGBitmapInfo)kCGImageAlphaNone);
                CGContextSetGrayFillColor(ctx,1,1);
                NSAttributedString *s=[[NSAttributedString alloc] initWithString:ranks[i] attributes:@{
                    (__bridge NSString *)kCTFontAttributeName:(__bridge id)font,
                    (__bridge NSString *)kCTForegroundColorFromContextAttributeName:@YES}];
                CTLineRef line=CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)s);
                CGContextSetTextPosition(ctx,5,22);
                CTLineDraw(line,ctx);
                normalize(buf,96,96,&refs[j][i]);
                CFRelease(line);
                CGContextRelease(ctx);
            }
            CFRelease(font);
        }
        CGColorSpaceRelease(gray);
    });
    unsigned char *mask=calloc(w*h,1);
    if (!mask) return 0;
    for(int y=h/7;y<h*6/7;y++) for(int x=w*27/100;x<w*89/100;x++) {
        const unsigned char *p=rgb+3*(y*w+x);
        if(p[0]>140 && p[0]>p[1]+40 && p[1]>p[2]+28) mask[y*w+x]=255;
    }
    Glyph sample;
    BOOL ok=normalize(mask,w,h,&sample);
    free(mask);
    if (!ok) return 0;
    int best=INT_MAX,second=INT_MAX,rank=0;
    for(int i=0;i<13;i++) {
        int score=INT_MAX;
        for(int j=0;j<3;j++){
            int diff=0;
            for(int n=0;n<SIDE*SIDE;n++) diff+=sample.pixels[n]!=refs[j][i].pixels[n];
            score=MIN(score,diff);
        }
        if(score<best){second=best;best=score;rank=i+2;}
        else second=MIN(second,score);
    }
    return best<112 && second-best>20 ? rank : 0;
}


// 只读指定的小块牌桌像素。临时图像与识别结果在本次调用内释放。
int cardlens_read(const unsigned char *rgb, size_t w, size_t h, int badge) {
    @autoreleasepool {
        if (badge) { int rank=badgeRank(rgb,(int)w,(int)h); if(rank) return rank; }
        CGColorSpaceRef color = CGColorSpaceCreateDeviceRGB();
        CGDataProviderRef data = CGDataProviderCreateWithData(NULL, rgb, w*h*3, NULL);
        CGImageRef image = CGImageCreate(w,h,8,24,w*3,color,(CGBitmapInfo)kCGImageAlphaNone,data,NULL,false,kCGRenderingIntentDefault);
        CGDataProviderRelease(data);
        CGColorSpaceRelease(color);
        if (!image) return 0;
        VNRecognizeTextRequest *request = [VNRecognizeTextRequest new];
        request.recognitionLanguages = @[@"zh-Hans",@"en-US"];
        request.usesLanguageCorrection = NO;
        request.minimumTextHeight = badge ? 0.18 : 0.035;
        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
        CGImageRelease(image);
        if (![handler performRequests:@[request] error:nil]) return 0;
        NSArray *levels = @[@"2",@"A",@"K",@"Q",@"J",@"10",@"9",@"8",@"7",@"6",@"5",@"4",@"3"];
        int flags = 0;
        for (VNRecognizedTextObservation *line in request.results) {
            VNRecognizedText *text = [line topCandidates:1].firstObject;
            if (!text) continue;
            NSString *s = [text.string.uppercaseString stringByReplacingOccurrencesOfString:@" " withString:@""];
            // 艺术字标题置信度低，只作为月卡文案的辅助证据。
            if (!badge && [s containsString:@"转运"] && [s containsString:@"包"]) flags |= 32;
            if (text.confidence < 0.35) continue;
            if (badge) {
                s = [s stringByReplacingOccurrencesOfString:@"本局打" withString:@""];
                NSUInteger i = [levels indexOfObject:s];
                if (i != NSNotFound) return (int)i+2;
            } else {
                if ([s containsString:@"继续游戏"] || [s containsString:@"再来一局"] ||
                    [s containsString:@"分享战绩"] || [s containsString:@"胜利"] || [s containsString:@"失败"]) flags |= 1;
                if ([s containsString:@"开通月卡"] || [s containsString:@"额外再多"] || [s containsString:@"月卡会员"]) flags |= 64;
                if ([s containsString:@"进贡"] || [s containsString:@"上贡"] || [s containsString:@"献贡"]) flags |= 2;
                if ([s containsString:@"还贡"] || [s containsString:@"回贡"]) flags |= 4;
                if ([s containsString:@"抗贡"] || [s containsString:@"免贡"]) flags |= 8;
                if ([s containsString:@"出牌"] || [s containsString:@"提示"]) flags |= 16;
            }
        }
        return flags;
    }
}
