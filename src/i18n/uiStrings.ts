import type { SupportedLanguageCode } from './languages';

export interface UiStrings {
  nav: {
    analyze: string;
    manual: string;
    catalog: string;
    history: string;
    reminders: string;
    uploadCta: string;
  };
  analyze: {
    headline: string;
    subtitle: string;
    dropTitle: string;
    dropHint: string;
    chooseImage: string;
    runAnalysis: string;
    rerunAnalysis: string;
    analyzing: string;
    replace: string;
    trySample: string;
    languageLabel: string;
    howItWorks: string;
  };
  report: {
    title: string;
    extracted: string;
    verified: string;
    confirm: string;
    unverified: string;
    safetyFlags: string;
    doctorNotes: string;
    safetySection: string;
    medicinesSection: string;
    noWarnings: string;
    noWarningsHint: string;
    dosage: string;
    frequency: string;
    activeIngredients: string;
    viewCatalog: string;
    listen: string;
    pause: string;
    editRecheck: string;
    copy: string;
    copied: string;
    print: string;
    newScan: string;
    translating: string;
    detectedPrefix: string;
    writtenAs: string;
    setReminders: string;
  };
  voice: {
    title: string;
    subtitle: string;
    listenFull: string;
    hearWarnings: string;
    preparing: string;
    pauseAudio: string;
    slower: string;
    normal: string;
    faster: string;
    readAlong: string;
    hideText: string;
  };
}

const ENGLISH_STRINGS: UiStrings = {
  nav: {
    analyze: 'Analyze',
    manual: 'Manual Check',
    catalog: 'Medicine Catalog',
    history: 'History',
    reminders: 'Reminders',
    uploadCta: 'Upload Prescription',
  },
  analyze: {
    headline: 'Verify prescriptions written in any language',
    subtitle:
      'Upload a prescription photo in Marathi, Hindi, English, Tamil, Telugu, Bengali, or any other language. We read the script, match Indian medicine brands, check interactions, and read everything aloud clearly.',
    dropTitle: 'Drop a prescription photo here',
    dropHint:
      'Supports handwritten or printed prescriptions in any language (JPG, PNG, WEBP up to 10 MB).',
    chooseImage: 'Choose image',
    runAnalysis: 'Run safety analysis',
    rerunAnalysis: 'Re-run safety analysis',
    analyzing: 'Analyzing prescription...',
    replace: 'Replace',
    trySample: 'Try a sample prescription',
    languageLabel: 'Report & voice language',
    howItWorks: 'How verification works',
  },
  report: {
    title: 'Verification Report',
    extracted: 'Extracted',
    verified: 'Verified',
    confirm: 'Confirm',
    unverified: 'Unverified',
    safetyFlags: 'Safety flags',
    doctorNotes: 'Doctor’s notes',
    safetySection: 'Safety & interaction checks',
    medicinesSection: 'Medicines on this prescription',
    noWarnings: 'No duplicate ingredients or known interactions flagged',
    noWarningsHint:
      'Verified medicines were checked for overlapping active molecules and known drug-drug interaction rules.',
    dosage: 'Dosage',
    frequency: 'Frequency & duration',
    activeIngredients: 'Active ingredients',
    viewCatalog: 'View in catalog',
    listen: 'Listen',
    pause: 'Pause',
    editRecheck: 'Edit & recheck',
    copy: 'Copy',
    copied: 'Copied',
    print: 'Print',
    newScan: 'New scan',
    translating: 'Translating report...',
    detectedPrefix: 'Detected',
    writtenAs: 'written as',
    setReminders: 'Set reminders',
  },
  voice: {
    title: 'Voice guide for easy listening',
    subtitle: 'Reads medicine names, simple daily timings, and safety warnings aloud at a calm pace.',
    listenFull: 'Listen to full prescription',
    hearWarnings: 'Hear warnings only',
    preparing: 'Preparing voice...',
    pauseAudio: 'Pause audio',
    slower: 'Slower',
    normal: 'Normal',
    faster: 'Faster',
    readAlong: 'Read along',
    hideText: 'Hide text',
  },
};

const HINDI_STRINGS: UiStrings = {
  nav: {
    analyze: 'जांच करें',
    manual: 'मैनुअल जांच',
    catalog: 'दवा सूची',
    history: 'इतिहास',
    reminders: 'रिमाइंडर',
    uploadCta: 'पर्चा अपलोड करें',
  },
  analyze: {
    headline: 'किसी भी भाषा में लिखे डॉक्टर के पर्चे की जांच करें',
    subtitle:
      'मराठी, हिन्दी, अंग्रेजी, तमिल, तेलुगु, बंगाली या किसी भी अन्य भाषा का पर्चा अपलोड करें। हम उसे पढ़कर भारतीय दवाओं से मिलाते हैं, जोखिम जांचते हैं और सरल आवाज में सुनाते हैं।',
    dropTitle: 'पर्चे की फोटो यहाँ रखें',
    dropHint: 'किसी भी भाषा के हाथ से लिखे या प्रिंटेड पर्चे (JPG, PNG, WEBP, 10 MB तक)।',
    chooseImage: 'फोटो चुनें',
    runAnalysis: 'सुरक्षा जांच शुरू करें',
    rerunAnalysis: 'दोबारा जांच करें',
    analyzing: 'पर्चे की जांच हो रही है...',
    replace: 'बदलें',
    trySample: 'उदाहरण पर्चा देखें',
    languageLabel: 'रिपोर्ट और आवाज की भाषा',
    howItWorks: 'जांच कैसे काम करती है',
  },
  report: {
    title: 'जांच रिपोर्ट',
    extracted: 'कुल दवाएं',
    verified: 'सत्यापित',
    confirm: 'पुष्टि करें',
    unverified: 'असत्यापित',
    safetyFlags: 'चेतावनियां',
    doctorNotes: 'डॉक्टर के निर्देश',
    safetySection: 'सुरक्षा और दवा टकराव जांच',
    medicinesSection: 'इस पर्चे की दवाएं',
    noWarnings: 'कोई दोहरी सामग्री या ज्ञात दवा टकराव नहीं मिला',
    noWarningsHint: 'सत्यापित दवाओं की सक्रिय सामग्री और आपसी टकराव नियमों से जांच की गई है।',
    dosage: 'खुराक',
    frequency: 'समय और अवधि',
    activeIngredients: 'सक्रिय तत्व',
    viewCatalog: 'सूची में देखें',
    listen: 'सुनें',
    pause: 'रोकें',
    editRecheck: 'बदलें व जांचें',
    copy: 'कॉपी',
    copied: 'कॉपी हुआ',
    print: 'प्रिंट',
    newScan: 'नया स्कैन',
    translating: 'रिपोर्ट का अनुवाद हो रहा है...',
    detectedPrefix: 'पहचानी गई भाषा',
    writtenAs: 'पर्चे पर लिखा',
    setReminders: 'रिमाइंडर सेट करें',
  },
  voice: {
    title: 'आसानी से सुनने के लिए आवाज गाइड',
    subtitle: 'दवाओं के नाम, रोज का समय और सुरक्षा चेतावनियां धीरे और साफ आवाज में सुनें।',
    listenFull: 'पूरा पर्चा सुनें',
    hearWarnings: 'केवल चेतावनियां सुनें',
    preparing: 'आवाज तैयार हो रही है...',
    pauseAudio: 'आवाज रोकें',
    slower: 'धीमा',
    normal: 'सामान्य',
    faster: 'तेज',
    readAlong: 'लिखा हुआ पढ़ें',
    hideText: 'छुपाएं',
  },
};

const MARATHI_STRINGS: UiStrings = {
  nav: {
    analyze: 'तपासणी',
    manual: 'मॅन्युअल तपासणी',
    catalog: 'औषध यादी',
    history: 'इतिहास',
    reminders: 'स्मरणपत्रे',
    uploadCta: 'चिठ्ठी अपलोड करा',
  },
  analyze: {
    headline: 'कोणत्याही भाषेतील डॉक्टरांची चिठ्ठी तपासा',
    subtitle:
      'मराठी, हिंदी, इंग्रजी, तमिळ, तेलुगू, बंगाली किंवा इतर कोणत्याही भाषेतील प्रिस्क्रिप्शनचा फोटो अपलोड करा. आम्ही ते वाचून भारतीय औषधांशी जुळवतो, धोके तपासतो आणि सोप्या आवाजात ऐकवतो.',
    dropTitle: 'प्रिस्क्रिप्शनचा फोटो येथे टाका',
    dropHint: 'कोणत्याही भाषेतील हाताने लिहिलेली किंवा प्रिंटेड चिठ्ठी (JPG, PNG, WEBP, 10 MB पर्यंत).',
    chooseImage: 'फोटो निवडा',
    runAnalysis: 'सुरक्षा तपासणी सुरू करा',
    rerunAnalysis: 'पुन्हा तपासा',
    analyzing: 'चिठ्ठी तपासत आहे...',
    replace: 'बदला',
    trySample: 'नमुना चिठ्ठी वापरून पहा',
    languageLabel: 'अहवाल आणि आवाजाची भाषा',
    howItWorks: 'तपासणी कशी होते',
  },
  report: {
    title: 'तपासणी अहवाल',
    extracted: 'एकूण औषधे',
    verified: 'पडताळलेली',
    confirm: 'खात्री करा',
    unverified: 'अपडताळलेली',
    safetyFlags: 'इशारे',
    doctorNotes: 'डॉक्टरांच्या सूचना',
    safetySection: 'सुरक्षा आणि औषध संयोग तपासणी',
    medicinesSection: 'या चिठ्ठीवरील औषधे',
    noWarnings: 'कोणतेही दुहेरी घटक किंवा ज्ञात धोकादायक संयोग आढळले नाहीत',
    noWarningsHint: 'पडताळलेल्या औषधांचे घटक आणि आपसी परिणाम तपासले आहेत.',
    dosage: 'मात्रा',
    frequency: 'वेळ आणि कालावधी',
    activeIngredients: 'मुख्य घटक',
    viewCatalog: 'यादीत पहा',
    listen: 'ऐका',
    pause: 'थांबवा',
    editRecheck: 'बदला आणि तपासा',
    copy: 'कॉपी',
    copied: 'कॉपी झाले',
    print: 'प्रिंट',
    newScan: 'नवीन स्कॅन',
    translating: 'अहवाल भाषांतरित होत आहे...',
    detectedPrefix: 'ओळखलेली भाषा',
    writtenAs: 'चिठ्ठीवर लिहिलेले',
    setReminders: 'स्मरणपत्रे सेट करा',
  },
  voice: {
    title: 'सहज ऐकण्यासाठी आवाज मार्गदर्शक',
    subtitle: 'औषधांची नावे, दिवसाच्या वेळा आणि सुरक्षा इशारे शांत व स्पष्ट आवाजात ऐका.',
    listenFull: 'संपूर्ण चिठ्ठी ऐका',
    hearWarnings: 'फक्त इशारे ऐका',
    preparing: 'आवाज तयार होत आहे...',
    pauseAudio: 'आवाज थांबवा',
    slower: 'हळू',
    normal: 'सामान्य',
    faster: 'जलद',
    readAlong: 'लिहिलेले वाचा',
    hideText: 'लपवा',
  },
};

export function getUiStrings(lang: SupportedLanguageCode): UiStrings {
  if (lang === 'hi') return HINDI_STRINGS;
  if (lang === 'mr') return MARATHI_STRINGS;
  return ENGLISH_STRINGS;
}
