Pod::Spec.new do |s|
  s.name           = 'SkeyprHaptics'
  s.version        = '1.0.0'
  s.summary        = 'Continuous Core Haptics for the Skeypr launch film'
  s.description    = 'Plays a single continuous haptic event driven by an intensity parameter curve — a real crescendo, rather than a fast sequence of discrete impacts.'
  s.author         = 'Skeypr'
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = {
    :ios => '16.4',
    :tvos => '16.4'
  }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
