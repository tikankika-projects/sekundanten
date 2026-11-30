/** Operating-system metadata is neither material nor a withheld learner entry. */
export const osMetadata = (name: string, platform: NodeJS.Platform = process.platform) => {
  const key = platform === 'win32' ? name.normalize('NFC').toLowerCase() : name;
  return key === (platform === 'win32' ? '.ds_store' : '.DS_Store') || key.startsWith('._') ||
    /^(?:thumbs\.db|desktop\.ini)$/i.test(key) || key === (platform === 'win32' ? 'icon\r' : 'Icon\r') || key.startsWith('~$');
};
