const { withXcodeProject, withDangerousMod } = require('@expo/config-plugins');
const path = require('path');
const fs = require('fs');

// The reel video renderer (native-modules/ios/ReelRenderer.swift + bridge).
// ios/ is checked in, so these are already there; this plugin keeps them
// after `expo prebuild --clean`. The bridging header comes from withCloudKit.
const FILES = ['ReelRenderer.swift', 'ReelRendererBridge.m'];
const PROJECT_NAME = 'VacationPhotos';

function withReelRendererFiles(config) {
  return withDangerousMod(config, [
    'ios',
    async (config) => {
      const projectRoot = config.modRequest.projectRoot;
      const sourceDir = path.join(projectRoot, 'native-modules', 'ios');
      const targetDir = path.join(projectRoot, 'ios', PROJECT_NAME);

      for (const file of FILES) {
        const source = path.join(sourceDir, file);
        if (fs.existsSync(source)) {
          fs.copyFileSync(source, path.join(targetDir, file));
          console.log(`[withReelRenderer] Copied ${file}`);
        } else {
          console.log(`[withReelRenderer] WARNING: ${file} not found at ${source}`);
        }
      }
      return config;
    },
  ]);
}

function withReelRendererXcode(config) {
  return withXcodeProject(config, async (config) => {
    const project = config.modResults;
    const targets = project.pbxNativeTargetSection();
    const target = Object.keys(targets).find((key) => targets[key].name === PROJECT_NAME);
    if (!target) {
      console.log('[withReelRenderer] Could not find main target');
      return config;
    }
    const group = project.findPBXGroupKey({ name: PROJECT_NAME });

    for (const file of FILES) {
      const filePath = `${PROJECT_NAME}/${file}`;
      if (project.hasFile(filePath)) continue;
      project.addSourceFile(filePath, { target }, group);
      console.log(`[withReelRenderer] Added ${file} to Xcode project`);
    }
    return config;
  });
}

module.exports = function withReelRenderer(config) {
  config = withReelRendererFiles(config);
  config = withReelRendererXcode(config);
  return config;
};
