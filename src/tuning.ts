export const defaults = {
  stiffness: 1, damping: 1, friction: 1, balance: .85, upper: 1, lower: 1, speed: 1,
  hip: 1.1, knee: 1.1, ankle: 1.1, hipDamping: 1, kneeDamping: 1.05, ankleDamping: 1.1, legDamping: 1, alignment: 1, steering: 1, steeringDamping: 1, grip: 1,
  butter: 1, switchDifficulty: .35,
  torsoTwist: 1, torsoLean: 1, shoulders: 1, arms: 1, armExtension: 1, upperDamping: 1, shoulderDamping: 1.05, elbowDamping: 1.05,
  compressionSpeed: 1, compressionDepth: 1, compressionStrength: 1, extensionStrength: 1, releaseResponse: 1,
  airAssistance: .15, airControl: 1, angularDamping: 1, landingAssistance: .30, correctionTorque: 24,
};
export type Settings = typeof defaults;
type Row = [keyof Settings, string, number, number, number?];

export const tuningGroups: [string, Row[]][] = [
  ['Lower body', [
    ['hip','Hip stiffness',.4,1.7], ['knee','Knee stiffness',.4,1.7], ['ankle','Ankle stiffness',.4,1.7],
    ['hipDamping','Hip damping',.45,1.7], ['kneeDamping','Knee damping',.45,1.7], ['ankleDamping','Ankle damping',.45,1.7],
    ['butter','Butter response',0,1.5], ['switchDifficulty','Switch difficulty',0,1],
    ['legDamping','Leg damping',.45,1.7], ['alignment','Ski alignment',0,1.6],
    ['steering','Steering response',.35,1.65], ['steeringDamping','Steering damping',.35,1.8], ['grip','Edge grip',0,2],
  ]],
  ['Upper body', [
    ['torsoTwist','Torso twist strength',.25,1.6], ['torsoLean','Torso lean strength',.25,1.6],
    ['shoulders','Shoulder strength',.25,1.65], ['armExtension','Arm extension',0,1.45],
    ['arms','Arm muscle strength',.35,1.65], ['upperDamping','Upper-body damping',.45,1.65],
    ['shoulderDamping','Shoulder damping',.45,1.65], ['elbowDamping','Elbow damping',.45,1.65],
  ]],
  ['Jump', [
    ['compressionSpeed','Compression speed',.35,1.8], ['compressionDepth','Compression depth',.35,1.35], ['compressionStrength','Compression strength',.5,1.45],
    ['extensionStrength','Extension strength',0,1.6], ['releaseResponse','Release response',.4,1.8],
  ]],
  ['Air and landing', [
    ['airAssistance','Air stability assistance',0,1], ['airControl','Air control strength',.15,1.6],
    ['angularDamping','Angular damping',0,2], ['landingAssistance','Landing leg damping',0,1],
    ['correctionTorque','Maximum correction torque (Nm)',0,65,1],
  ]],
  ['General', [
    ['stiffness','Joint stiffness',.35,1.65], ['damping','Joint damping',.45,1.45],
    ['friction','Snow friction',0,2], ['balance','Ground balance assistance',0,1.5],
    ['upper','Upper-body strength',.15,1.65], ['lower','Leg muscle strength',.15,1.65],
    ['speed','Simulation speed',.1,1.5],
  ]],
];
