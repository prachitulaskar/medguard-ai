import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'medguard-ai/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
