#!/usr/bin/env node
// Copies the version from package.json into the Android and iOS projects.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const v = require(path.join(root, 'package.json')).version;
const [a, b, c] = v.split('.').map(Number);
const code = a * 10000 + b * 100 + c;
const gradle = path.join(root, 'android', 'app', 'build.gradle');
if (fs.existsSync(gradle)) {
  fs.writeFileSync(gradle, fs.readFileSync(gradle, 'utf8')
    .replace(/versionCode \d+/, 'versionCode ' + code)
    .replace(/versionName "[^"]*"/, 'versionName "' + v + '"'));
}
const pbx = path.join(root, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj');
if (fs.existsSync(pbx)) {
  fs.writeFileSync(pbx, fs.readFileSync(pbx, 'utf8')
    .replace(/MARKETING_VERSION = [^;]+;/g, 'MARKETING_VERSION = ' + v + ';')
    .replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, 'CURRENT_PROJECT_VERSION = ' + code + ';'));
}
console.log('App version set to ' + v + ' (' + code + ')');
