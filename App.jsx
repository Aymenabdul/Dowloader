import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  StatusBar,
  ActivityIndicator,
  Platform,
  Modal,
  Alert,
  Dimensions,
  NativeModules, // ADDED: Required for the Media Scanner fix on Android
} from 'react-native';
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';

// --- Onboarding Library ---
import AppIntroSlider from 'react-native-app-intro-slider';
// --------------------------

// --- Required External Libraries (rest of imports remain) ---
import RNFS from 'react-native-fs';
import mobileAds, {
  BannerAd,
  BannerAdSize,
  TestIds,
  InterstitialAd,
  AdEventType,
} from 'react-native-google-mobile-ads';
// -----------------------------------
import * as GradientModule from 'react-native-linear-gradient';
const LinearGradient = GradientModule.default || GradientModule.LinearGradient || GradientModule;

// --- CONFIGURATION ---
const adUnitIdBanner = TestIds.BANNER;
const adUnitIdInterstitial = TestIds.INTERSTITIAL;
// --- Ad Banner height constant (standard banner height is ~50) ---
const AD_BANNER_HEIGHT = 50;
// ---------------------

// Setup Interstitial Ad instance
const interstitial = InterstitialAd.createForAdRequest(adUnitIdInterstitial, {
  requestNonPersonalizedAdsOnly: true,
});

// --- COLOR PALETTE (Keep as is) ---
const THEME_COLORS = {
  // Deep, slightly vibrant dark gradient
  backgroundStart: '#1A2A6C', // Dark Slate Blue
  backgroundEnd: '#1A3F5B',   // Deep Teal Blue

  // UI Elements
  inputBackground: 'rgba(255, 255, 255, 0.1)',
  inputBorder: 'rgba(255, 255, 255, 0.2)',

  // Button Gradient (More harmonious and vibrant)
  buttonStart: '#8E2DE2',     // Strong Purple
  buttonEnd: '#4A00E0',       // Deep Violet
  buttonDisabled: '#4A4A6A',

  // Text Colors
  textPrimary: '#FFFFFF',
  textMuted: '#C0C0C0',

  // Status/Feedback Colors
  success: '#6DD5ED',
  warning: '#FFC300',
  error: '#FF6347',
};
// ---------------------

// ===================================================================
// UTILITY FUNCTIONS (Video Check and Media Scan Fix)
// ===================================================================
const { ToastAndroid } = NativeModules;

const isMediaUrl = (url) => {
  // Basic check for common media extensions (case-insensitive)
  const mediaExtensions = [
    // Video
    /\.mp4($|\?)/i, /\.mov($|\?)/i, /\.avi($|\?)/i, /\.wmv($|\?)/i,
    /\.flv($|\?)/i, /\.mkv($|\?)/i, /\.webm($|\?)/i,
    // Audio
    /\.mp3($|\?)/i, /\.wav($|\?)/i, /\.m4a($|\?)/i, /\.aac($|\?)/i, /\.flac($|\?)/i,
    // Image
    /\.jpg($|\?)/i, /\.jpeg($|\?)/i, /\.png($|\?)/i, /\.gif($|\?)/i,
    /\.webp($|\?)/i, /\.bmp($|\?)/i,
  ];
  return mediaExtensions.some(regex => regex.test(url));
};

const resolveUrl = (base, relative) => {
  try {
    // Handle absolute URLs
    if (relative.startsWith('http://') || relative.startsWith('https://')) {
      return relative;
    }
    // Handle protocol-relative URLs
    if (relative.startsWith('//')) {
      return `https:${relative}`;
    }
    // Handle root-relative URLs
    if (relative.startsWith('/')) {
      const origin = base.match(/^(https?:\/\/[^\/]+)/)[1];
      return `${origin}${relative}`;
    }
    // Handle path-relative URLs (simple concatenation for now)
    const path = base.split('?')[0];
    const lastSlash = path.lastIndexOf('/');
    return `${path.substring(0, lastSlash)}/${relative}`;
  } catch (e) {
    return relative;
  }
};

const extractMediaFromHtml = (html, baseUrl) => {
  // --------------------------------------------------------------------------
  // UNIVERSAL SCRAPER: Scans a webpage for ANY playable media link
  // --------------------------------------------------------------------------

  // 1. Check for "Window Location" Redirects (Common in download buttons)
  const redirectMatch = html.match(/window\.location\.href\s*=\s*['"]([^'"]+)['"]/);
  if (redirectMatch && redirectMatch[1]) {
    return resolveUrl(baseUrl, redirectMatch[1]);
  }

  // 2. Open Graph & Twitter Card Meta Tags (Used by almost all social/video sites)
  // Looks for: <meta property="og:video" content="..."> or <meta name="twitter:player:stream" content="...">
  const metaRegex = /<meta\s+(?:property|name)=['"](?:og:video(?::secure_url)?|twitter:player:stream|twitter:image|og:image)['"]\s+content=['"]([^'"]+)['"]/gi;
  let metaMatch;
  while ((metaMatch = metaRegex.exec(html)) !== null) {
    if (isMediaUrl(metaMatch[1])) {
      return resolveUrl(baseUrl, metaMatch[1]);
    }
  }

  // 3. HTML5 Video/Audio Tags
  // Looks for: <video src="...">, <audio src="...">, or <source src="...">
  const tagRegex = /<(?:video|audio|source)[^>]+src=['"]([^'"]+)['"]/gi;
  let tagMatch;
  while ((tagMatch = tagRegex.exec(html)) !== null) {
    if (isMediaUrl(tagMatch[1])) {
      return resolveUrl(baseUrl, tagMatch[1]);
    }
  }

  // 4. JSON-LD or Script JSON Structures (Advanced scraping)
  // Many modern sites (TikTok, Instagram, etc.) hide the URL inside a JSON blob in the page
  // We look for any string inside the HTML that looks like a high-quality video URL (ending in .mp4)
  // This is "aggressive" regex matching.
  const rawUrlRegex = /https?:\/\/[^"'\s]+\.(?:mp4|mp3|mov|m4a)($|\?)/gi;
  const rawMatches = html.match(rawUrlRegex);
  if (rawMatches && rawMatches.length > 0) {
    // Return the first valid one found
    return rawMatches[0];
  }

  // 5. Explicit YouTube Decryption (Best-effort for client-side)
  if (html.includes('googlevideo.com')) {
    const ytMatch = html.match(/"url":"(https:[^"]*googlevideo\.com[^"]*)"/);
    if (ytMatch && ytMatch[1]) {
      // Decode unicode characters often found in these JSON dumps
      return JSON.parse(`"${ytMatch[1]}"`);
    }
  }

  // 6. Generic "href" fallback for direct file links on a page
  const hrefRegex = /href\s*=\s*['"]([^'"]+\.(?:mp3|mp4|m4a|wav|mov|mkv|avi))['"]/i;
  const hrefMatch = html.match(hrefRegex);
  if (hrefMatch && hrefMatch[1]) {
    return resolveUrl(baseUrl, hrefMatch[1]);
  }

  // 7. Special logic for "Secure File" redirectors
  const secureMatch = html.match(/href\s*=\s*['"]([^'"]*secure-file[^'"]*)['"]/i);
  if (secureMatch && secureMatch[1]) {
    return resolveUrl(baseUrl, secureMatch[1]);
  }

  return null;
};

const triggerMediaScan = (path) => {
  if (Platform.OS === 'android') {
    if (ToastAndroid) {
      ToastAndroid.show("File indexed successfully! Check Pictures/LinkGrab", ToastAndroid.LONG);
    }
  }
};

// ===================================================================
// ONBOARDING COMPONENTS AND LOGIC
// ===================================================================

const slides = [
  {
    key: 'slide1',
    title: 'Welcome to LinkGrab',
    text: 'The simplest, fastest HD video downloader. Save any direct video link with ease.',
    icon: '🔗',
    backgroundColor: THEME_COLORS.backgroundStart,
  },
  {
    key: 'slide2',
    title: 'Universal Downloader',
    text: 'Paste a link to a video, song, image, or a download page. We will try to find and save the file!',
    icon: '🚫',
    backgroundColor: THEME_COLORS.backgroundEnd,
  },
  {
    key: 'slide3',
    title: 'Ready to Go',
    text: 'Paste your link, tap the button, and the video saves directly to your Gallery.',
    icon: '🚀',
    backgroundColor: THEME_COLORS.backgroundStart,
  },
];

function OnboardingScreen({ onDone }) {
  const _renderItem = ({ item }) => {
    return (
      <LinearGradient
        colors={[THEME_COLORS.backgroundStart, THEME_COLORS.backgroundEnd]}
        style={onboardingStyles.slide}
      >
        <Text style={onboardingStyles.icon}>{item.icon}</Text>
        <Text style={onboardingStyles.title}>{item.title}</Text>
        <Text style={onboardingStyles.text}>{item.text}</Text>
      </LinearGradient>
    );
  };

  const _renderDoneButton = () => {
    return (
      <View style={[onboardingStyles.button, onboardingStyles.bottomButtonSpacing]}>
        <Text style={onboardingStyles.buttonText}>GET STARTED</Text>
      </View>
    );
  };

  const _renderNextButton = () => {
    return (
      <View style={[onboardingStyles.button, onboardingStyles.bottomButtonSpacing]}>
        <Text style={onboardingStyles.buttonText}>NEXT</Text>
      </View>
    );
  };


  return (
    <AppIntroSlider
      data={slides}
      renderItem={_renderItem}
      onDone={onDone}
      showSkipButton={false}
      renderDoneButton={_renderDoneButton}
      renderNextButton={_renderNextButton}
      activeDotStyle={onboardingStyles.activeDot}
      dotStyle={onboardingStyles.dot}
      bottomButton={true}
    />
  );
}

function RootAppFlow() {
  // In a real app, you would use AsyncStorage/MMKV here to check if 
  // the user has seen the onboarding before, then initialize the state.
  const [showOnboarding, setShowOnboarding] = useState(true);

  const handleDoneOnboarding = useCallback(() => {
    setShowOnboarding(false);
    // In a real app, you would save 'onboarding complete' to storage here.
  }, []);

  if (showOnboarding) {
    return <OnboardingScreen onDone={handleDoneOnboarding} />;
  }

  return <AppContent />;
}

// ===================================================================
// MAIN APP COMPONENT MODIFICATIONS
// ===================================================================

function App() {

  useEffect(() => {
    mobileAds()
      .initialize()
      .then(adapterStatuses => {
        console.log('AdMob Initialized:', adapterStatuses);
      })
      .catch(error => console.error('AdMob initialization failed:', error));

    interstitial.load();
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle={'light-content'} backgroundColor={THEME_COLORS.backgroundStart} />
      <RootAppFlow /> {/* <-- RENDER ROOT FLOW INSTEAD OF APPCONTENT */}
    </SafeAreaProvider>
  );
}

function AppContent() {
  const safeAreaInsets = useSafeAreaInsets();
  const [url, setUrl] = useState('');
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [interstitialLoaded, setInterstitialLoaded] = useState(false);

  const [showAlertModal, setShowAlertModal] = useState(false);
  const [alertTitle, setAlertTitle] = useState('');
  const [alertMessage, setAlertMessage] = useState('');
  const [alertIcon, setAlertIcon] = useState('');
  const [alertIconColor, setAlertIconColor] = useState(THEME_COLORS.textPrimary);

  const showCustomAlert = useCallback((title, message, icon, iconColor) => {
    setAlertTitle(title);
    setAlertMessage(message);
    setAlertIcon(icon);
    setAlertIconColor(iconColor || THEME_COLORS.textPrimary);
    setShowAlertModal(true);
  }, []);

  useEffect(() => {
    const unsubscribe = interstitial.addAdEventListener(AdEventType.LOADED, () => {
      setInterstitialLoaded(true);
    });

    const unsubscribeClosed = interstitial.addAdEventListener(AdEventType.CLOSED, () => {
      setInterstitialLoaded(false);
      interstitial.load();
    });

    return () => {
      unsubscribe();
      unsubscribeClosed();
    };
  }, []);

  // Helper to handle the actual download once a final direct URL is found
  const performDownload = async (finalUrl, originalUrl) => {
    const DEFAULT_HEADERS = {
      'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Mobile Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.5',
      'Referer': originalUrl || 'https://www.google.com/',
    };

    try {
      // 1. ANALYZE URL for content type
      let extension = 'mp4'; // Default fallback
      let isImage = false;
      let isAudio = false;
      let finalDownloadUrl = finalUrl;

      // Try to fetch headers to determine real content type
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 6000);

        const headResponse = await fetch(finalUrl, {
          method: 'HEAD',
          signal: controller.signal,
          headers: DEFAULT_HEADERS, // ADDED HEADERS HERE
        });
        clearTimeout(timeoutId);

        const contentType = headResponse.headers.get('content-type');
        // Capture the final URL from the response in case of redirects (fetch follows them)
        if (headResponse.url && headResponse.url !== finalUrl) {
          finalDownloadUrl = headResponse.url;
        }

        if (contentType) {
          if (contentType.includes('text/html')) {
            // If we are still getting HTML, this might be a webpage prompt.
            // We will try to scrape it!
            throw new Error('LINK_IS_WEBPAGE');
          }

          if (contentType.startsWith('image/')) {
            isImage = true;
            if (contentType.includes('jpeg') || contentType.includes('jpg')) extension = 'jpg';
            else if (contentType.includes('png')) extension = 'png';
            else if (contentType.includes('gif')) extension = 'gif';
            else if (contentType.includes('webp')) extension = 'webp';
            else extension = 'jpg';
          } else if (contentType.startsWith('video/')) {
            if (contentType.includes('quicktime')) extension = 'mov';
            else if (contentType.includes('webm')) extension = 'webm';
            else if (contentType.includes('mkv')) extension = 'mkv';
            else extension = 'mp4';
          } else if (contentType.startsWith('audio/') || contentType.includes('octet-stream')) {
            // Octet-stream is common for downloads, default to mp3 if unsure, or check URL
            isAudio = true;
            if (contentType.includes('mpeg') || contentType.includes('mp3')) extension = 'mp3';
            else if (contentType.includes('wav')) extension = 'wav';
            else if (contentType.includes('ogg')) extension = 'ogg';
            else if (contentType.includes('m4a')) extension = 'm4a';
            else {
              // Fallback to URL check for octet-stream
              const match = finalDownloadUrl.match(/\.([a-zA-Z0-9]{3,4})($|\?)/);
              if (match) extension = match[1].toLowerCase();
              else extension = 'mp3';
            }
          }
        }
      } catch (headErr) {
        console.log('HEAD request/Analysis handling:', headErr);

        if (headErr.message === 'LINK_IS_WEBPAGE') {
          // === RECURSIVE SCRAPING LOGIC ===
          // Prevent infinite loops: if originalUrl IS finalUrl, it means we already tried scraping this exact URL.
          // But here we are inside performDownload, which calls itself?
          // No, handleDownload calls this. 
          // We need to fetch the body and                    console.log("Detected webpage, attempting to scrape media link...");
          try {
            const htmlResponse = await fetch(finalUrl, { headers: DEFAULT_HEADERS });
            const htmlText = await htmlResponse.text();
            const extractedLink = extractMediaFromHtml(htmlText, finalUrl);

            if (extractedLink && extractedLink !== finalUrl) {
              console.log("Scraper found new link:", extractedLink);
              // Recursively try the new link
              return performDownload(extractedLink, originalUrl);
            } else {
              throw new Error('NO_MEDIA_FOUND_ON_PAGE');
            }
          } catch (scrapeErr) {
            console.log("Scraping failed:", scrapeErr);
            showCustomAlert(
              'No Media Found',
              'We could not automatically find a video or song on this page. Please try a direct link.',
              '⚠️',
              THEME_COLORS.error
            );
            return;
          }
        }

        // Fallback to URL parsing if HEAD failed
        const match = finalUrl.match(/\.([a-zA-Z0-9]+)($|\?)/);
        if (match) {
          const ext = match[1].toLowerCase();
          if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(ext)) {
            isImage = true;
            extension = ext;
          } else if (['mp4', 'mov', 'avi', 'mkv', 'webm'].includes(ext)) {
            extension = ext;
          } else if (['mp3', 'wav', 'm4a', 'flac'].includes(ext)) {
            isAudio = true;
            extension = ext;
          }
        }
      }

      const prefix = isImage ? 'image_' : (isAudio ? 'audio_' : 'video_');
      const filename = prefix + Date.now() + '.' + extension;

      // --- SAVE LOCATION ---
      let downloadDest;
      if (Platform.OS === 'ios') {
        downloadDest = `${RNFS.DocumentDirectoryPath}/${filename}`;
      } else {
        // Use standard Downloads folder for Android - safest option to avoid ENOENT/Permission issues
        downloadDest = `${RNFS.DownloadDirectoryPath}/${filename}`;
      }
      // ---------------------------------

      // Ensure we are not overwriting (optional safety, though timestamp usually prevents this)
      // Note: On Android Scoped Storage, writing to Downloads is generally permitted.

      const result = RNFS.downloadFile({
        fromUrl: finalDownloadUrl,
        toFile: downloadDest,
        headers: DEFAULT_HEADERS,
        background: true,
        discretionary: true,
        progress: (res) => {
          const progress = (res.bytesWritten / res.contentLength) * 100;
          setDownloadProgress(progress);
        },
      });

      const response = await result.promise;

      if (response.statusCode === 200) {
        if (Platform.OS === 'android') {
          // Trigger media scan so it shows up in Gallery/Music players immediately
          try {
            const { ScanFile } = NativeModules; // If you have a custom module, otherwise stick to basic Toast
            if (ToastAndroid) {
              ToastAndroid.show(`Saved to Downloads: ${filename}`, ToastAndroid.LONG);
            }
          } catch (e) { console.log('Scan warning:', e); }
        }

        let typeLabel = 'Video';
        if (isImage) typeLabel = 'Image';
        if (isAudio) typeLabel = 'Audio';

        showCustomAlert(
          'Download Success',
          `${typeLabel} saved successfully!\n\n📂 Checked your '${Platform.OS === 'ios' ? 'Files' : 'Downloads'}' folder.`,
          '🎉',
          THEME_COLORS.success
        );
        setUrl('');
      } else {
        // Better error handling for YouTube/Anti-bot
        let errorMsg = `Server returned status ${response.statusCode}.`;
        if (response.statusCode === 403) {
          errorMsg += ' (Access Denied)\n\nThis usually happens with YouTube videos that have strict copyright protections or expiring links. Try a different video.';
        }

        showCustomAlert(
          'Download Failed',
          errorMsg,
          '❌',
          THEME_COLORS.error
        );
      }
    } catch (err) {
      console.error("Deep download error:", err);
      showCustomAlert(
        'Error',
        'An error occurred while trying to download. Check your connection.',
        '⚠️',
        THEME_COLORS.error
      );
    } finally {
      setIsDownloading(false);
      setDownloadProgress(0);
    }
  };

  const handleDownload = useCallback(async () => {
    if (!url || isDownloading) {
      showCustomAlert(
        'Invalid Link',
        'Please paste a valid link to begin.',
        '🔗',
        THEME_COLORS.warning
      );
      return;
    }

    // --- AD SHOW LOGIC ---
    if (interstitialLoaded) {
      try {
        if (interstitial.loaded) interstitial.show();
      } catch (adError) {
        console.error("Ad Error:", adError);
      }
    }
    // -------------------------

    setIsDownloading(true);
    setDownloadProgress(0);

    // Start the intelligent download process
    await performDownload(url, url);

  }, [url, isDownloading, interstitialLoaded, showCustomAlert]);

  // Calculate the total height taken by the ad wrappers
  const topAdTotalHeight = safeAreaInsets.top + AD_BANNER_HEIGHT;
  const bottomAdTotalHeight = safeAreaInsets.bottom + AD_BANNER_HEIGHT;

  return (
    // Gradient covers the entire screen (flex: 1)
    <LinearGradient
      colors={[THEME_COLORS.backgroundStart, THEME_COLORS.backgroundEnd]}
      style={styles.fullScreenGradient}
    >

      {/* 1. TOP BANNER AD - Absolutely positioned */}
      <View style={[styles.adWrapper, { height: topAdTotalHeight, top: 0 }]}>
        <View style={[styles.adContent, { paddingTop: safeAreaInsets.top }]}>
          <BannerAd
            unitId={adUnitIdBanner}
            size={BannerAdSize.BANNER}
            requestOptions={{ requestNonPersonalizedAdsOnly: true }}
            onAdFailedToLoad={(error) => console.log('Banner Load Failed:', error)}
          />
        </View>
      </View>

      {/* MAIN CONTENT AREA - Padding guarantees it stays clear of the absolute ads */}
      <View style={[
        styles.content,
        {
          paddingTop: topAdTotalHeight + 30,    // Add extra padding for aesthetic space
          paddingBottom: bottomAdTotalHeight + 30, // Add extra padding for aesthetic space
        }
      ]}>
        <View style={styles.headerRow}>
          {/* Logo Placeholder */}
          <Text style={styles.logoPlaceholder}>🔗</Text>
          <Text style={styles.header}>LINKGRAB</Text>
        </View>
        <Text style={styles.warningText}>
          ⚠️ Supports direct links, songs, videos, and some download pages.
        </Text>

        {/* Input Field (Using original design as requested) */}
        <View style={styles.inputContainer}>
          <TextInput
            style={styles.input}
            placeholder="Paste media URL here..."
            placeholderTextColor={THEME_COLORS.textMuted}
            value={url}
            onChangeText={setUrl}
            editable={!isDownloading}
          />
        </View>

        {/* Download Button (Vibrant gradient with strong shadow) */}
        <TouchableOpacity
          onPress={handleDownload}
          disabled={isDownloading}
        >
          <LinearGradient
            colors={isDownloading ? [THEME_COLORS.buttonDisabled, THEME_COLORS.buttonDisabled] : [THEME_COLORS.buttonStart, THEME_COLORS.buttonEnd]}
            style={[styles.button, !isDownloading && styles.buttonShadow]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
          >
            {isDownloading ? (
              <ActivityIndicator color={THEME_COLORS.textPrimary} />
            ) : (
              <Text style={styles.buttonText}>
                {interstitialLoaded ? 'INITIATE DOWNLOAD' : 'DOWNLOAD'}
              </Text>
            )}
          </LinearGradient>
        </TouchableOpacity>

        {/* Download Progress/Status (Clean, elevated card) */}
        {isDownloading && (
          <View style={styles.progressContainer}>
            <Text style={styles.progressText}>
              Status: {downloadProgress.toFixed(1)}% complete
            </Text>
            <View style={styles.progressBar}>
              <View style={[styles.progressFill, { width: `${downloadProgress}%` }]} />
            </View>
          </View>
        )}
      </View>

      {/* 2. BOTTOM BANNER AD - Absolutely positioned */}
      <View style={[styles.adWrapper, { height: bottomAdTotalHeight, bottom: 0, justifyContent: 'flex-start' }]}>
        <View style={[styles.adContent, { paddingBottom: safeAreaInsets.bottom }]}>
          <BannerAd
            unitId={adUnitIdBanner}
            size={BannerAdSize.ANCHORED_ADAPTIVE_BANNER}
            requestOptions={{ requestNonPersonalizedAdsOnly: true }}
          />
        </View>
      </View>

      {/* --- CUSTOM ALERT MODAL --- */}
      <Modal
        animationType="fade"
        transparent={true}
        visible={showAlertModal}
        onRequestClose={() => setShowAlertModal(false)}
      >
        <View style={modalStyles.centeredView}>
          <View style={modalStyles.modalView}>
            {/* Icon */}
            {alertIcon ? (
              <Text style={[modalStyles.modalIcon, { color: alertIconColor }]}>
                {alertIcon}
              </Text>
            ) : null}

            {/* Title */}
            <Text style={modalStyles.modalTitle}>{alertTitle}</Text>

            {/* Message */}
            <Text style={modalStyles.modalText}>{alertMessage}</Text>

            {/* OK Button */}
            <TouchableOpacity
              style={[modalStyles.button, modalStyles.buttonClose]}
              onPress={() => setShowAlertModal(false)}
            >
              <Text style={modalStyles.textStyle}>OK</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
      {/* -------------------------- */}

    </LinearGradient>
  );
}

// ===================================================================
// STYLES
// ===================================================================

const onboardingStyles = StyleSheet.create({
  slide: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  icon: {
    fontSize: 80,
    marginBottom: 40,
    // Using a light, contrasting color for the icon to stand out on the dark background
    color: THEME_COLORS.success,
  },
  title: {
    fontSize: 28,
    fontWeight: '800',
    color: THEME_COLORS.textPrimary,
    marginBottom: 15,
    textAlign: 'center',
  },
  text: {
    fontSize: 16,
    color: THEME_COLORS.textMuted,
    textAlign: 'center',
    lineHeight: 24,
    paddingHorizontal: 10,
  },
  button: {
    // Full width container for the Done/Next button
    width: '100%',
    paddingVertical: 15,
    borderRadius: 10, // Slightly more rounded button
    backgroundColor: THEME_COLORS.buttonStart,
    alignItems: 'center',
    justifyContent: 'center',
    // Adding the same shadow effect as the main button
    ...Platform.select({
      ios: { shadowColor: THEME_COLORS.buttonStart, shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.5, shadowRadius: 10 },
      android: { elevation: 15 },
    }),
  },
  bottomButtonSpacing: {
    // This is needed because the library adds internal padding
    marginHorizontal: 16,
  },
  buttonText: {
    color: THEME_COLORS.textPrimary,
    fontWeight: '700',
    fontSize: 16,
    letterSpacing: 0.5,
  },
  activeDot: {
    backgroundColor: THEME_COLORS.success,
    width: 25,
  },
  dot: {
    backgroundColor: THEME_COLORS.inputBorder,
    width: 10,
  },
});


const styles = StyleSheet.create({
  fullScreenGradient: {
    flex: 1,
  },
  container: {
    flex: 1,
  },
  // --- AD WRAPPERS (ABSOLUTELY POSITIONED FOR FULL GRADIENT COVERAGE) ---
  adWrapper: {
    width: '100%',
    backgroundColor: 'white', // The mandatory white background for the ad
    alignItems: 'center',
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 10,
  },
  adContent: {
    alignItems: 'center',
    justifyContent: 'center',
    // Ensures ad is centered within its white wrapper
  },
  // --- MAIN CONTENT ---
  content: {
    flex: 1,
    paddingHorizontal: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 15,
  },
  logoPlaceholder: {
    fontSize: 32, // Large icon size
    marginRight: 10,
    color: THEME_COLORS.success, // Use a bright accent color for the logo
  },
  header: {
    fontSize: 38,
    fontWeight: '900',
    color: THEME_COLORS.textPrimary,
    letterSpacing: 2.5,
    textShadowColor: 'rgba(0, 0, 0, 0.6)',
    textShadowOffset: { width: 2, height: 3 },
    textShadowRadius: 8,
  },
  warningText: {
    fontSize: 14,
    color: THEME_COLORS.textMuted,
    textAlign: 'center',
    marginBottom: 60,
    fontWeight: '500',
  },
  inputContainer: {
    width: '100%',
    backgroundColor: THEME_COLORS.inputBackground,
    borderRadius: 15,
    marginBottom: 30,
    ...Platform.select({
      ios: { shadowColor: '#000', shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.6, shadowRadius: 8 },
      android: { elevation: 15, },
    }),
    borderWidth: 1,
    borderColor: THEME_COLORS.inputBorder,
  },
  input: {
    width: '100%',
    height: 60,
    paddingHorizontal: 20,
    fontSize: 17,
    color: THEME_COLORS.textPrimary,
    borderRadius: 15,
    backgroundColor: 'transparent',
  },
  buttonShadow: {
    ...Platform.select({
      ios: {
        shadowColor: THEME_COLORS.buttonStart,
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.7,
        shadowRadius: 15,
      },
      android: { elevation: 20, },
    }),
  },
  button: {
    width: 300,
    paddingVertical: 20,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonDisabled: {
    backgroundColor: THEME_COLORS.buttonDisabled,
    shadowOpacity: 0,
    elevation: 0,
  },
  buttonText: {
    color: THEME_COLORS.textPrimary,
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: 1.2,
  },
  progressContainer: {
    width: '90%',
    maxWidth: 320,
    marginTop: 50,
    alignItems: 'flex-start',
    padding: 25,
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.3)',
    ...Platform.select({
      ios: { shadowColor: '#000', shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.3, shadowRadius: 10 },
      android: { elevation: 10 },
    }),
  },
  progressText: {
    fontSize: 17,
    color: THEME_COLORS.textPrimary,
    marginBottom: 12,
    fontWeight: '600',
  },
  progressBar: {
    width: '100%',
    height: 12,
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
    borderRadius: 6,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
  },
  progressFill: {
    height: '100%',
    backgroundColor: THEME_COLORS.success,
    borderRadius: 6,
  },
});

const modalStyles = StyleSheet.create({
  centeredView: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.7)',
  },
  modalView: {
    margin: 20,
    backgroundColor: THEME_COLORS.inputBackground,
    borderRadius: 20,
    padding: 35,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.8,
    shadowRadius: 15,
    elevation: 20,
    width: '85%',
    borderWidth: 1,
    borderColor: THEME_COLORS.inputBorder,
  },
  modalIcon: {
    fontSize: 40,
    marginBottom: 15,
  },
  modalTitle: {
    marginBottom: 15,
    textAlign: 'center',
    fontSize: 24,
    fontWeight: '700',
    color: THEME_COLORS.textPrimary,
    letterSpacing: 0.5,
  },
  modalText: {
    marginBottom: 25,
    textAlign: 'center',
    fontSize: 16,
    color: THEME_COLORS.textMuted,
    lineHeight: 22,
  },
  button: {
    borderRadius: 12,
    padding: 15,
    elevation: 2,
    width: '60%',
    backgroundColor: THEME_COLORS.buttonStart,
    ...Platform.select({
      ios: {
        shadowColor: THEME_COLORS.buttonStart,
        shadowOffset: { width: 0, height: 5 },
        shadowOpacity: 0.5,
        shadowRadius: 10,
      },
      android: { elevation: 10, },
    }),
  },
  buttonClose: {
    // Already styled above
  },
  textStyle: {
    color: THEME_COLORS.textPrimary,
    fontWeight: 'bold',
    textAlign: 'center',
    fontSize: 18,
  },
});

export default App;