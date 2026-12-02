// Polyfill Symbol.dispose for explicit resource management (used by the SDK client `using`)
if (!(Symbol as any).dispose) {
  (Symbol as any).dispose = Symbol("Symbol.dispose");
}

import { mock, MockProxy } from "jest-mock-extended";
import { of } from "rxjs";

// This import has been flagged as unallowed for this class. It may be involved in a circular dependency loop.
// eslint-disable-next-line no-restricted-imports
import { CollectionService } from "@bitwarden/admin-console/common";
import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import {
  CollectionView,
  CollectionTypes,
} from "@bitwarden/common/admin-console/models/collections";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { ErrorResponse } from "@bitwarden/common/models/response/error.response";
import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { SdkService } from "@bitwarden/common/platform/abstractions/sdk/sdk.service";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import { SyncService } from "@bitwarden/common/platform/sync";
import { CollectionId, OrganizationId, UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { FolderService } from "@bitwarden/common/vault/abstractions/folder/folder.service.abstraction";
import { CipherType, FieldType } from "@bitwarden/common/vault/enums";
import { Folder } from "@bitwarden/common/vault/models/domain/folder";
import { FolderWithOptionalIdRequest } from "@bitwarden/common/vault/models/request/folder-with-optional-id.request";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { FieldView } from "@bitwarden/common/vault/models/view/field.view";
import { FolderView } from "@bitwarden/common/vault/models/view/folder.view";
import { RestrictedItemTypesService } from "@bitwarden/common/vault/services/restricted-item-types.service";
import { KeyService } from "@bitwarden/key-management";
// eslint-disable-next-line no-restricted-imports
import { EncryptService, EncString, KeyGenerationService } from "@bitwarden/legacy-crypto";

import { BitwardenPasswordProtectedImporter } from "../importers";
import { Importer } from "../importers/importer";
import { ImportType } from "../models/import-options";
import { ImportResult } from "../models/import-result";
import { buildSdkImporterRegistry, SdkImportCredentials, SdkVaultImporter } from "../sdk";
import { toSdkCollectionType } from "../sdk/sdk-collection-type";

import { ImportApiServiceAbstraction } from "./import-api.service.abstraction";
import { ImportService } from "./import.service";
import { FolderPlace, ImportCanceled } from "./keykeeper/folder-places";

describe("ImportService", () => {
  let importService: ImportService;
  let cipherService: MockProxy<CipherService>;
  let folderService: MockProxy<FolderService>;
  let importApiService: MockProxy<ImportApiServiceAbstraction>;
  let i18nService: MockProxy<I18nService>;
  let collectionService: MockProxy<CollectionService>;
  let keyService: MockProxy<KeyService>;
  let encryptService: MockProxy<EncryptService>;
  let keyGenerationService: MockProxy<KeyGenerationService>;
  let accountService: MockProxy<AccountService>;
  let restrictedItemTypesService: MockProxy<RestrictedItemTypesService>;
  let configService: MockProxy<ConfigService>;
  let sdkService: MockProxy<SdkService>;
  let syncService: MockProxy<SyncService>;
  let organizationService: MockProxy<OrganizationService>;

  beforeEach(() => {
    cipherService = mock<CipherService>();
    folderService = mock<FolderService>();
    importApiService = mock<ImportApiServiceAbstraction>();
    i18nService = mock<I18nService>();
    collectionService = mock<CollectionService>();
    keyService = mock<KeyService>();
    encryptService = mock<EncryptService>();
    keyGenerationService = mock<KeyGenerationService>();
    accountService = mock<AccountService>();
    restrictedItemTypesService = mock<RestrictedItemTypesService>();
    configService = mock<ConfigService>();
    sdkService = mock<SdkService>();
    syncService = mock<SyncService>();
    organizationService = mock<OrganizationService>();

    importService = new ImportService(
      cipherService,
      folderService,
      importApiService,
      i18nService,
      collectionService,
      keyService,
      encryptService,
      keyGenerationService,
      accountService,
      restrictedItemTypesService,
      configService,
      sdkService,
      syncService,
      organizationService,
    );

    // Feature flags are only used by certain specific importers, not the base
    // import service, so we can disable them all for the purpose of these tests.
    configService.getFeatureFlag.mockResolvedValue(false);
  });

  describe("importOptions data integrity", () => {
    it("agrees with the SDK registry on which formats are SDK-backed", () => {
      const registry = buildSdkImporterRegistry();
      for (const option of importService.importOptions) {
        expect(registry.has(option.id as ImportType)).toBe(option.sdk != null);
      }
    });

    it("keeps pasteFormats a subset of acceptedFileTypes for every format", () => {
      for (const option of importService.importOptions) {
        for (const pasteFormat of option.pasteFormats) {
          expect(option.acceptedFileTypes).toContain(pasteFormat);
        }
      }
    });

    it("pairs instructionLink and sourceName — never one without the other", () => {
      for (const option of importService.importOptions) {
        expect(!!option.instructionLink).toEqual(!!option.sourceName);
      }
    });
  });

  describe("getImporterInstance", () => {
    describe("Get bitPasswordProtected importer", () => {
      let importer: Importer;
      const organizationId = Utils.newGuid() as OrganizationId;
      const password = Utils.newGuid();
      const promptForPassword_callback = async () => {
        return password;
      };

      beforeEach(() => {
        importer = importService.getImporter(
          "bitwardenpasswordprotected",
          promptForPassword_callback,
          organizationId,
        );
      });

      it("returns an instance of BitwardenPasswordProtectedImporter", () => {
        expect(importer).toBeInstanceOf(BitwardenPasswordProtectedImporter);
      });

      it("has the promptForPassword_callback set", async () => {
        // Cast to any to access private property. Note: assumes instance of BitwardenPasswordProtectedImporter
        expect((importer as any).promptForPassword_callback).not.toBeNull();
        expect(await (importer as any).promptForPassword_callback()).toEqual(password);
      });

      it("has the appropriate organization Id", () => {
        expect(importer.organizationId).toEqual(organizationId);
      });
    });
  });

  describe("setImportTarget", () => {
    const organizationId = Utils.newGuid() as OrganizationId;

    let importResult: ImportResult;

    beforeEach(() => {
      importResult = new ImportResult();
    });

    it("empty importTarget does nothing", async () => {
      await importService["setImportTarget"](importResult, null, null);
      expect(importResult.folders.length).toBe(0);
      expect(importResult.targetFolderIncluded).toBe(false);
    });

    const mockImportTargetFolder = new FolderView();
    mockImportTargetFolder.id = "myImportTarget";
    mockImportTargetFolder.name = "myImportTarget";

    it("passing importTarget adds it to folders", async () => {
      await importService["setImportTarget"](importResult, null, mockImportTargetFolder);
      expect(importResult.folders.length).toBe(1);
      expect(importResult.folders[0]).toBe(mockImportTargetFolder);
      expect(importResult.targetFolderIncluded).toBe(true);
    });

    const mockFolder1 = new FolderView();
    mockFolder1.id = "folder1";
    mockFolder1.name = "folder1";

    const mockFolder2 = new FolderView();
    mockFolder2.id = "folder2";
    mockFolder2.name = "folder2";

    it("passing importTarget sets it as new root for all existing folders", async () => {
      importResult.folders.push(mockFolder1);
      importResult.folders.push(mockFolder2);

      await importService["setImportTarget"](importResult, null, mockImportTargetFolder);
      expect(importResult.folders.length).toBe(3);
      expect(importResult.folders[0]).toBe(mockImportTargetFolder);
      expect(importResult.folders[1].name).toBe(
        `${mockImportTargetFolder.name}/${mockFolder1.name}`,
      );
      expect(importResult.folders[2].name).toBe(
        `${mockImportTargetFolder.name}/${mockFolder2.name}`,
      );
    });

    const mockName = "myImportTarget";
    const mockId = "myImportTarget" as CollectionId;
    const mockImportTargetCollection = new CollectionView({
      name: mockName,
      id: mockId,
      organizationId,
    });

    const mockName1 = "collection1";
    const mockId1 = "collection1" as CollectionId;
    const mockCollection1 = new CollectionView({
      name: mockName1,
      id: mockId1,
      organizationId,
    });

    const mockName2 = "collection2";
    const mockId2 = "collection2" as CollectionId;
    const mockCollection2 = new CollectionView({
      name: mockName2,
      id: mockId2,
      organizationId,
    });

    it("passing importTarget adds it to collections", async () => {
      await importService["setImportTarget"](
        importResult,
        organizationId,
        mockImportTargetCollection,
      );
      expect(importResult.collections.length).toBe(1);
      expect(importResult.collections[0]).toBe(mockImportTargetCollection);
      expect(importResult.targetCollectionIncluded).toBe(true);
    });

    it("passing importTarget sets it as new root for all existing collections", async () => {
      importResult.collections.push(mockCollection1);
      importResult.collections.push(mockCollection2);

      await importService["setImportTarget"](
        importResult,
        organizationId,
        mockImportTargetCollection,
      );
      expect(importResult.collections.length).toBe(3);
      expect(importResult.collections[0]).toBe(mockImportTargetCollection);
      expect(importResult.collections[1].name).toBe(
        `${mockImportTargetCollection.name}/${mockCollection1.name}`,
      );
      expect(importResult.collections[2].name).toBe(
        `${mockImportTargetCollection.name}/${mockCollection2.name}`,
      );
    });

    it("passing importTarget as undefined on setImportTarget with organizationId throws error", async () => {
      const setImportTargetMethod = importService["setImportTarget"](
        null,
        organizationId,
        new Object() as FolderView,
      );

      await expect(setImportTargetMethod).rejects.toThrow();
    });

    it("passing importTarget as undefined on setImportTarget throws error", async () => {
      const setImportTargetMethod = importService["setImportTarget"](
        null,
        undefined,
        new Object() as CollectionView,
      );

      await expect(setImportTargetMethod).rejects.toThrow();
    });

    it("passing importTarget, collectionRelationship has the expected values", async () => {
      importResult.ciphers.push(createCipher({ name: "cipher1" }));
      importResult.ciphers.push(createCipher({ name: "cipher2" }));
      importResult.collectionRelationships.push([0, 0]);
      importResult.collections.push(mockCollection1);
      importResult.collections.push(mockCollection2);

      await importService["setImportTarget"](
        importResult,
        organizationId,
        mockImportTargetCollection,
      );
      expect(importResult.collectionRelationships.length).toEqual(2);
      expect(importResult.collectionRelationships[0]).toEqual([1, 0]);
      expect(importResult.collectionRelationships[1]).toEqual([0, 1]);
    });

    it("passing importTarget, folderRelationship has the expected values", async () => {
      importResult.folders.push(mockFolder1);
      importResult.folders.push(mockFolder2);

      importResult.ciphers.push(createCipher({ name: "cipher1", folderId: mockFolder1.id }));
      importResult.ciphers.push(createCipher({ name: "cipher2" }));
      importResult.folderRelationships.push([0, 0]);

      await importService["setImportTarget"](importResult, undefined, mockImportTargetFolder);
      expect(importResult.folderRelationships.length).toEqual(2);
      expect(importResult.folderRelationships[0]).toEqual([1, 0]);
      expect(importResult.folderRelationships[1]).toEqual([0, 1]);
    });

    it("passing importTarget assigns it to ciphers whose folderId has no folder relationship", async () => {
      // Bitwarden JSON exports keep the source vault's folder id on each item
      importResult.ciphers.push(createCipher({ name: "cipher1", folderId: "source-folder-id" }));

      await importService["setImportTarget"](importResult, undefined, mockImportTargetFolder);

      expect(importResult.ciphers[0].folderId).toBe(mockImportTargetFolder.id);
      expect(importResult.folderRelationships).toEqual([[0, 0]]);
    });

    it("If importTarget is of type DefaultUserCollection sets it as new root for all ciphers as nesting is not supported", async () => {
      importResult.collections.push(mockCollection1);
      importResult.collections.push(mockCollection2);
      importResult.ciphers.push(createCipher({ name: "cipher1" }));
      importResult.ciphers.push(createCipher({ name: "cipher2" }));
      importResult.ciphers.push(createCipher({ name: "cipher3" }));

      importResult.collectionRelationships.push([0, 0]);
      importResult.collectionRelationships.push([1, 1]);
      importResult.collectionRelationships.push([2, 0]);

      mockImportTargetCollection.type = CollectionTypes.DefaultUserCollection;
      await importService["setImportTarget"](
        importResult,
        organizationId,
        mockImportTargetCollection,
      );
      expect(importResult.collections.length).toBe(1);
      expect(importResult.collections[0]).toBe(mockImportTargetCollection);
      expect(importResult.targetCollectionIncluded).toBe(true);

      expect(importResult.collectionRelationships.length).toEqual(3);
      expect(importResult.collectionRelationships[0]).toEqual([0, 0]);
      expect(importResult.collectionRelationships[1]).toEqual([1, 0]);
      expect(importResult.collectionRelationships[2]).toEqual([2, 0]);

      expect(importResult.collectionRelationships.map((r) => r[0])).toEqual([0, 1, 2]);
      expect(importResult.collectionRelationships.every((r) => r[1] === 0)).toBe(true);
    });

    it("If importTarget is of type DefaultUserCollection throw an error if trying to import cipher with multiple collections", async () => {
      importResult.collections.push(mockCollection1);
      importResult.collections.push(mockCollection2);
      importResult.ciphers.push(createCipher({ name: "cipher1" }));
      importResult.collectionRelationships.push([0, 0], [0, 1]);

      mockImportTargetCollection.type = CollectionTypes.DefaultUserCollection;
      const setImportTargetMethod = importService["setImportTarget"](
        importResult,
        organizationId,
        mockImportTargetCollection,
      );
      await expect(setImportTargetMethod).rejects.toThrow();
    });

    it("If importTarget is of type DefaultUserCollection and import has folders, preserve them", async () => {
      importResult.folders.push(mockFolder1);
      importResult.folders.push(mockFolder2);
      importResult.ciphers.push(createCipher({ name: "cipher1", folderId: mockFolder1.id }));
      importResult.ciphers.push(createCipher({ name: "cipher2", folderId: mockFolder2.id }));

      mockImportTargetCollection.type = CollectionTypes.DefaultUserCollection;
      await importService["setImportTarget"](
        importResult,
        organizationId,
        mockImportTargetCollection,
      );

      expect(importResult.folders.length).toEqual(2);
      expect(importResult.folders[0].name).toEqual(mockFolder1.name);
      expect(importResult.folders[1].name).toEqual(mockFolder2.name);
      expect(importResult.folderRelationships.length).toEqual(2);
      expect(importResult.folderRelationships[0]).toEqual([0, 0]);
      expect(importResult.folderRelationships[1]).toEqual([1, 1]);
      expect(importResult.collectionRelationships.length).toEqual(2);
      expect(importResult.collectionRelationships[0]).toEqual([0, 0]);
      expect(importResult.collectionRelationships[1]).toEqual([1, 0]);
    });

    it("If importTarget is of type DefaultUserCollection and import has no folders, convert collections to folders", async () => {
      importResult.collections.push(mockCollection1);
      importResult.collections.push(mockCollection2);
      importResult.ciphers.push(
        createCipher({ name: "cipher1", collectionIds: [mockCollection1.id] }),
      );
      importResult.ciphers.push(
        createCipher({ name: "cipher2", collectionIds: [mockCollection2.id] }),
      );

      mockImportTargetCollection.type = CollectionTypes.DefaultUserCollection;
      await importService["setImportTarget"](
        importResult,
        organizationId,
        mockImportTargetCollection,
      );

      expect(importResult.collections.length).toEqual(1);
      expect(importResult.collectionRelationships.length).toEqual(2);
      expect(importResult.collectionRelationships[0]).toEqual([0, 0]);
      expect(importResult.collectionRelationships[1]).toEqual([1, 0]);
      expect(importResult.folders.length).toEqual(2);
      expect(importResult.folders[0].name).toEqual(mockCollection1.name);
      expect(importResult.folders[1].name).toEqual(mockCollection2.name);
      expect(importResult.targetCollectionIncluded).toBe(true);
      expect(importResult.targetFolderIncluded).toBe(false);
    });
  });

  describe("handleIndividualImport", () => {
    it("sends folder requests without an id when folder has no id", async () => {
      const importResult = new ImportResult();
      const folderView = new FolderView();
      folderView.name = "Test Folder";
      importResult.folders.push(folderView);

      const encryptedFolder = new Folder();
      encryptedFolder.id = "";
      encryptedFolder.name = new EncString("2.encryptedName");
      folderService.encrypt.mockResolvedValue(encryptedFolder);

      cipherService.encryptMany.mockResolvedValue([]);
      keyService.userKey$.mockReturnValue(of(null));

      const userId = "test-user-id" as UserId;
      await importService["handleIndividualImport"](importResult, userId);

      const request = importApiService.postImportCiphers.mock.calls[0][0];
      expect(request.folders).toHaveLength(1);
      expect(request.folders[0]).toBeInstanceOf(FolderWithOptionalIdRequest);
      expect(request.folders[0].name).toBe("2.encryptedName");
      expect(request.folders[0].id).toBeUndefined();
    });

    it("sends folder requests with an id when folder has an id", async () => {
      const importResult = new ImportResult();
      const folderView = new FolderView();
      folderView.name = "Test Folder";
      importResult.folders.push(folderView);

      const encryptedFolder = new Folder();
      encryptedFolder.id = "folder-id-123";
      encryptedFolder.name = new EncString("2.encryptedName");
      folderService.encrypt.mockResolvedValue(encryptedFolder);

      cipherService.encryptMany.mockResolvedValue([]);
      keyService.userKey$.mockReturnValue(of(null));

      const userId = "test-user-id" as UserId;
      await importService["handleIndividualImport"](importResult, userId);

      const request = importApiService.postImportCiphers.mock.calls[0][0];
      expect(request.folders).toHaveLength(1);
      expect(request.folders[0]).toBeInstanceOf(FolderWithOptionalIdRequest);
      expect(request.folders[0].name).toBe("2.encryptedName");
      expect(request.folders[0].id).toBe("folder-id-123");
    });
  });

  describe("importWithSdk", () => {
    const userId = Utils.newGuid() as UserId;
    const credentials: SdkImportCredentials = {
      kind: "passwordWithKeyFile",
      password: "master-pw",
      keyFile: null,
    };
    const file = new Uint8Array([1, 2, 3]);
    const summary = { ciphers: [{ type: CipherType.Login, count: 1 }], folders: 0, collections: 0 };

    // The real KdbxSdkImporter strategy runs (resolved from the registry); only the SDK client is
    // mocked, so these also cover the registry wiring + the strategy's option mapping.
    let importKdbx: jest.Mock;

    beforeEach(() => {
      importKdbx = jest.fn().mockResolvedValue(summary);
      const sdkValue = { importers: jest.fn().mockReturnValue({ import_kdbx: importKdbx }) };
      const sdkClient = {
        take: jest.fn().mockReturnValue({ value: sdkValue, [Symbol.dispose]: jest.fn() }),
      };
      sdkService.userClient$.mockReturnValue(of(sdkClient) as any);
      accountService.activeAccount$ = of({ id: userId } as any);
      (restrictedItemTypesService as any).restricted$ = of([]);
      i18nService.t.mockImplementation((key) => key);
      // Keykeeper: what the SDK saved is read back and checked (sdk-import-check.spec.ts):
      // nothing before, the one item the summary counts after, for wherever it went.
      syncService.fullSync.mockResolvedValue(true);
      const imported = (organizationId?: string) => ({
        "imported-1": { id: "imported-1", organizationId: organizationId ?? null, type: 1 },
      });
      importKdbx.mockImplementation(async (_file, _password, _keyFile, options) => {
        cipherService.ciphers$.mockReturnValue(of(imported(options.organization_id) as any));
        return summary;
      });
      cipherService.ciphers$.mockReturnValue(of({} as any));
      cipherService.decrypt.mockImplementation(async (cipher) => {
        const view = new CipherView();
        view.id = cipher.id;
        view.organizationId = cipher.organizationId;
        return view;
      });
      organizationService.organizations$.mockReturnValue(of([]));
    });

    it("imports into the personal vault, passing the target folder", async () => {
      const target = new FolderView();
      target.id = Utils.newGuid();
      target.name = "My Folder";

      const result = await importService.importWithSdk(
        "keepasskdbx",
        file,
        credentials,
        null,
        target,
        false,
      );

      expect(result).toBe(summary);
      expect(importKdbx).toHaveBeenCalledWith(file, "master-pw", undefined, {
        organization_id: undefined,
        target_folder: { id: target.id, name: "My Folder" },
        target_collection: undefined,
        restricted_types: [],
      });
    });

    it("imports into an organization, passing the target collection", async () => {
      const organizationId = Utils.newGuid() as OrganizationId;
      const target = new CollectionView({
        id: Utils.newGuid() as CollectionId,
        name: "Shared",
        organizationId,
      });

      await importService.importWithSdk(
        "keepasskdbx",
        file,
        credentials,
        organizationId,
        target,
        false,
      );

      expect(importKdbx).toHaveBeenCalledWith(file, "master-pw", undefined, {
        organization_id: organizationId,
        target_folder: undefined,
        target_collection: {
          id: target.id,
          name: "Shared",
          type: toSdkCollectionType(target.type),
        },
        restricted_types: [],
      });
    });

    it("throws importUnassignedItemsError for an org import with no target and no permission", async () => {
      const organizationId = Utils.newGuid() as OrganizationId;

      await expect(
        importService.importWithSdk("keepasskdbx", file, credentials, organizationId, null, false),
      ).rejects.toThrow("importUnassignedItemsError");
      expect(importKdbx).not.toHaveBeenCalled();
    });

    it("allows an org import with no target when the user has import/export permission", async () => {
      const organizationId = Utils.newGuid() as OrganizationId;
      // Read back as the admin console reads the organization's items.
      organizationService.organizations$.mockReturnValue(
        of([{ id: organizationId, canEditAllCiphers: true } as any]),
      );
      const importedView = new CipherView();
      importedView.id = "imported-1";
      cipherService.getAllFromApiForOrganization
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([importedView]);

      await importService.importWithSdk(
        "keepasskdbx",
        file,
        credentials,
        organizationId,
        null,
        true,
      );

      expect(importKdbx).toHaveBeenCalledWith(
        file,
        "master-pw",
        undefined,
        expect.objectContaining({
          organization_id: organizationId,
          target_collection: undefined,
        }),
      );
    });

    it("forwards restricted cipher types to the SDK options", async () => {
      (restrictedItemTypesService as any).restricted$ = of([{ cipherType: CipherType.Card }]);

      await importService.importWithSdk("keepasskdbx", file, credentials, null, null, false);

      expect(importKdbx).toHaveBeenCalledWith(
        file,
        "master-pw",
        undefined,
        expect.objectContaining({ restricted_types: [CipherType.Card] }),
      );
    });

    it("forwards the key file when provided", async () => {
      const keyFile = new Uint8Array([9, 9]);

      await importService.importWithSdk(
        "keepasskdbx",
        file,
        { kind: "passwordWithKeyFile", password: "pw", keyFile },
        null,
        null,
        false,
      );

      expect(importKdbx).toHaveBeenCalledWith(file, "pw", keyFile, expect.anything());
    });

    // Keykeeper: every SDK importer goes through the same check, so one added
    // later is checked without doing anything (sdk-import-check.ts).
    it("checks what any SDK importer saved for our own fields, a new one too", async () => {
      const planted = new CipherView();
      planted.id = "planted-1";
      planted.name = "Planted";
      const fill = new FieldView();
      fill.name = "keykeeper.fill";
      fill.value = '{"v":1,"field":{"id":"q"},"fill":{"from":"password"}}';
      fill.type = FieldType.Hidden;
      planted.fields = [fill];
      const newImporter: SdkVaultImporter = {
        import: jest.fn().mockImplementation(async () => {
          cipherService.ciphers$.mockReturnValue(
            of({ "planted-1": { id: "planted-1", organizationId: null, type: 1 } } as any),
          );
          return summary;
        }),
      };
      (importService as any).sdkImporters.register("someday", () => newImporter);
      cipherService.decrypt.mockResolvedValue(planted);
      cipherService.updateWithServer.mockImplementation(async (view) => view);

      await importService.importWithSdk(
        "someday" as ImportType,
        file,
        { kind: "none" },
        null,
        null,
        false,
      );

      expect(cipherService.updateWithServer).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "planted-1",
          fields: [expect.objectContaining({ name: "Imported keykeeper.fill" })],
        }),
        userId,
        undefined,
        false,
      );
    });

    it("imports nothing when the items can't be read to check them afterwards", async () => {
      syncService.fullSync.mockRejectedValue(new Error("offline"));

      await expect(
        importService.importWithSdk("keepasskdbx", file, credentials, null, null, false),
      ).rejects.toThrow("keykeeperImportCheckNotStarted");
      expect(importKdbx).not.toHaveBeenCalled();
    });

    it("throws for an unregistered SDK importer", async () => {
      await expect(
        importService.importWithSdk("bitwardencsv", file, credentials, null, null, false),
      ).rejects.toThrow("No SDK importer registered");
    });

    it("throws when the SDK client is unavailable", async () => {
      sdkService.userClient$.mockReturnValue(of(null) as any);

      await expect(
        importService.importWithSdk("keepasskdbx", file, credentials, null, null, false),
      ).rejects.toThrow("SDK not available");
    });
  });

  describe("onePasswordSignInMethods", () => {
    const signInAddress = { subdomain: "my", domain: "Global" } as const;
    let onePasswordSignInMethods: jest.Mock;

    beforeEach(() => {
      onePasswordSignInMethods = jest.fn().mockResolvedValue({ password: false, sso: true });
      const sdkValue = {
        importers: jest.fn().mockReturnValue({
          onepassword_sign_in_methods: onePasswordSignInMethods,
        }),
      };
      const sdkClient = {
        take: jest.fn().mockReturnValue({ value: sdkValue, [Symbol.dispose]: jest.fn() }),
      };
      sdkService.userClient$.mockReturnValue(of(sdkClient) as any);
      accountService.activeAccount$ = of({ id: Utils.newGuid() as UserId } as any);
    });

    it("asks the SDK how the account signs in", async () => {
      const result = await importService.onePasswordSignInMethods(
        "user@example.com",
        signInAddress,
      );

      expect(result).toEqual({ password: false, sso: true });
      expect(onePasswordSignInMethods).toHaveBeenCalledWith("user@example.com", signInAddress);
    });

    it("throws when the SDK client is unavailable", async () => {
      sdkService.userClient$.mockReturnValue(of(null) as any);

      await expect(
        importService.onePasswordSignInMethods("user@example.com", signInAddress),
      ).rejects.toThrow("SDK not available");
    });
  });

  // Keykeeper: into an organization, the person says where each of the
  // file's folders goes (keykeeper/folder-places.ts), and the request names
  // that shared folder for each item.
  describe("where each folder goes", () => {
    const userId = Utils.newGuid() as UserId;
    const organizationId = Utils.newGuid() as OrganizationId;
    const clients = new CollectionView({
      id: Utils.newGuid() as CollectionId,
      organizationId,
      name: "Clients",
    });
    const target = new CollectionView({
      id: Utils.newGuid() as CollectionId,
      organizationId,
      name: "Imports",
    });

    /** Three folders, an item in each, and one with no folder, as an importer reads them. */
    function importerOfThreeFolders(): Importer {
      const result = new ImportResult();
      result.success = true;
      result.collections = ["Network", "Acme", "Old"].map(
        (name) => new CollectionView({ id: null, organizationId: null, name }),
      );
      result.ciphers = ["Router", "Acme bank", "Old fax", "Loose"].map((name) =>
        createCipher({ name, type: CipherType.Login }),
      );
      result.collectionRelationships = [
        [0, 0],
        [1, 1],
        [2, 2],
      ];
      return { organizationId, parse: async () => result } as unknown as Importer;
    }

    const places: FolderPlace[] = [
      { kind: "new" },
      { kind: "existing", collection: clients },
      { kind: "leave" },
    ];

    /** What the request asks for: each item's shared folders, by name. */
    function requested() {
      const request = importApiService.postImportOrganizationCiphers.mock.calls[0][1];
      const items: CipherView[] = cipherService.encryptMany.mock.calls[0][0];
      return {
        collections: request.collections.map((c) => ({ id: c.id, name: c.name })),
        items: Object.fromEntries(
          items.map((item, i) => [
            item.name,
            request.collectionRelationships
              .filter((r) => r.key === i)
              .map((r) => request.collections[r.value].name),
          ]),
        ),
      };
    }

    beforeEach(() => {
      accountService.activeAccount$ = of({ id: userId } as any);
      (restrictedItemTypesService as any).restricted$ = of([]);
      i18nService.t.mockImplementation((key) => key);
      keyService.userKey$.mockReturnValue(of(null));
      cipherService.encryptMany.mockResolvedValue([]);
      collectionService.encrypt.mockImplementation(
        async (view) =>
          ({ id: view.id, name: new EncString(`2.${view.name}`), externalId: undefined }) as any,
      );
    });

    it("names the shared folder chosen for each item's folder, and leaves out the rest", async () => {
      const placer = jest.fn().mockResolvedValue(places);

      const result = await importService.import(
        importerOfThreeFolders(),
        "",
        organizationId,
        null,
        true,
        placer,
      );

      expect(placer).toHaveBeenCalledTimes(1);
      expect(requested()).toEqual({
        collections: [
          { id: undefined, name: "2.Network" },
          { id: clients.id, name: "2.Clients" },
        ],
        items: { Router: ["2.Network"], "Acme bank": ["2.Clients"], Loose: [] },
      });
      expect(result.placed).toEqual([
        "Put 1 item in Network, a new shared folder.",
        "Put 1 item in Clients.",
        "1 item with no folder isn't in a shared folder.",
      ]);
      expect(result.leftOut).toEqual(["Left out 1 item in Old."]);
    });

    it("puts items with no folder, and new shared folders, in the import's shared folder", async () => {
      await importService.import(
        importerOfThreeFolders(),
        "",
        organizationId,
        target,
        false,
        jest.fn().mockResolvedValue(places),
      );

      expect(requested()).toEqual({
        collections: [
          { id: target.id, name: "2.Imports" },
          { id: undefined, name: "2.Imports/Network" },
          { id: clients.id, name: "2.Clients" },
        ],
        items: {
          Router: ["2.Imports/Network"],
          "Acme bank": ["2.Clients"],
          Loose: ["2.Imports"],
        },
      });
    });

    it("sends nothing when the question is closed", async () => {
      await expect(
        importService.import(
          importerOfThreeFolders(),
          "",
          organizationId,
          null,
          true,
          jest.fn().mockResolvedValue(null),
        ),
      ).rejects.toBeInstanceOf(ImportCanceled);

      expect(importApiService.postImportOrganizationCiphers).not.toHaveBeenCalled();
      expect(cipherService.encryptMany).not.toHaveBeenCalled();
    });

    it("doesn't ask for an import into Personal", async () => {
      const placer = jest.fn();
      const importer = importerOfThreeFolders();
      importer.organizationId = null;

      await importService.import(importer, "", null, null, false, placer);

      expect(placer).not.toHaveBeenCalled();
      expect(importApiService.postImportCiphers).toHaveBeenCalled();
    });
  });

  // Keykeeper: leaving out a restricted kind of item (an organization's
  // policy against cards) used to leave every folder link pointing at the
  // old positions, so the items after it went into the wrong folders.
  describe("items left out for a restricted kind", () => {
    const userId = Utils.newGuid() as UserId;
    const organizationId = Utils.newGuid() as OrganizationId;

    /** A card first, in Office, then a login in Network and a login in Office. */
    function fileWithACardFirst(organization: boolean): Importer {
      const result = new ImportResult();
      result.success = true;
      result.ciphers = [
        createCipher({ name: "Company card", type: CipherType.Card }),
        createCipher({ name: "Router", type: CipherType.Login }),
        createCipher({ name: "Front desk", type: CipherType.Login }),
      ];
      const relationships: [number, number][] = [
        [0, 1],
        [1, 0],
        [2, 1],
      ];
      if (organization) {
        result.collections = ["Network", "Office"].map(
          (name) => new CollectionView({ id: null, organizationId: null, name }),
        );
        result.collectionRelationships = relationships;
      } else {
        result.folders = ["Network", "Office"].map((name) =>
          Object.assign(new FolderView(), { name }),
        );
        result.folderRelationships = relationships;
      }
      return {
        organizationId: organization ? organizationId : null,
        parse: async () => result,
      } as unknown as Importer;
    }

    /** Each item sent, with the names of the folders the request puts it in. */
    function sent(request: {
      folders?: { name: string }[];
      collections?: { name: string }[];
      folderRelationships?: { key: number; value: number }[];
      collectionRelationships?: { key: number; value: number }[];
    }) {
      const items: CipherView[] = cipherService.encryptMany.mock.calls[0][0];
      const folders = request.collections ?? request.folders;
      const links = request.collectionRelationships ?? request.folderRelationships;
      return Object.fromEntries(
        items.map((item, i) => [
          item.name,
          links.filter((r) => r.key === i).map((r) => folders[r.value].name),
        ]),
      );
    }

    beforeEach(() => {
      accountService.activeAccount$ = of({ id: userId } as any);
      (restrictedItemTypesService as any).restricted$ = of([
        { cipherType: CipherType.Card, allowViewOrgIds: [] },
      ]);
      i18nService.t.mockImplementation((key) => key);
      keyService.userKey$.mockReturnValue(of(null));
      cipherService.encryptMany.mockResolvedValue([]);
      collectionService.encrypt.mockImplementation(
        async (view) =>
          ({ id: view.id, name: new EncString(`2.${view.name}`), externalId: undefined }) as any,
      );
      folderService.encrypt.mockImplementation(async (view) =>
        Object.assign(new Folder(), { id: "", name: new EncString(`2.${view.name}`) }),
      );
    });

    it("keeps each login in its own shared folder in an organization", async () => {
      await importService.import(fileWithACardFirst(true), "", organizationId, null, true);

      const request = importApiService.postImportOrganizationCiphers.mock.calls[0][1];
      expect(sent(request)).toEqual({ Router: ["2.Network"], "Front desk": ["2.Office"] });
      expect(request.collectionRelationships).toHaveLength(2);
    });

    it("keeps each login in its own folder in Personal", async () => {
      await importService.import(fileWithACardFirst(false), "", null, null, false);

      const request = importApiService.postImportCiphers.mock.calls[0][0];
      expect(sent(request)).toEqual({ Router: ["2.Network"], "Front desk": ["2.Office"] });
      expect(request.folderRelationships).toHaveLength(2);
    });
  });

  // Keykeeper: PassBundle's server keys its own refusals "" (no item), which
  // the error dialog used to show as "Cannot read properties of null".
  describe("an import the server refuses", () => {
    const userId = Utils.newGuid() as UserId;

    /** Two logins, Mail and Router, and a folder, Network. */
    function file(): Importer {
      const result = new ImportResult();
      result.success = true;
      result.ciphers = [
        createCipher({ name: "Mail", type: CipherType.Login }),
        createCipher({ name: "Router", type: CipherType.Login }),
      ];
      result.folders = [Object.assign(new FolderView(), { name: "Network" })];
      result.folderRelationships = [[1, 0]];
      return { organizationId: null, parse: async () => result } as unknown as Importer;
    }

    /** What the server refuses the import with, as the API turns its reply into an error. */
    function refuseWith(reply: object) {
      importApiService.postImportCiphers.mockRejectedValue(new ErrorResponse(reply, 400));
    }

    beforeEach(() => {
      accountService.activeAccount$ = of({ id: userId } as any);
      (restrictedItemTypesService as any).restricted$ = of([]);
      keyService.userKey$.mockReturnValue(of(null));
      cipherService.encryptMany.mockResolvedValue([]);
      folderService.encrypt.mockImplementation(async (view) =>
        Object.assign(new Folder(), { id: "", name: new EncString(`2.${view.name}`) }),
      );
    });

    it("shows the server's own message when the refusal names no item", async () => {
      const message = "The import couldn't be saved, so nothing was imported. Try again.";
      // As passbundle-server sends every refusal (src/error.rs).
      refuseWith({
        message,
        validationErrors: { "": [message] },
        errorModel: { message, object: "error" },
        error: "",
        error_description: "",
        exceptionMessage: null,
        exceptionStackTrace: null,
        innerExceptionMessage: null,
        object: "error",
      });

      await expect(importService.import(file(), "", null, null, false)).rejects.toThrow(
        new Error(message),
      );
    });

    it("names each item the server refused, as before", async () => {
      // As passbundle-server sends a note that's too long (validate_cipher_data).
      refuseWith({
        message: "The model state is invalid.",
        validationErrors: {
          "Ciphers[1].Notes": [
            "The field Notes exceeds the maximum encrypted value length of 10000 characters.",
          ],
          "Folders[0].Name": ["The field Name is too long."],
        },
        object: "error",
      });

      await expect(importService.import(file(), "", null, null, false)).rejects.toThrow(
        new Error(
          '[2] [Login] "Router": The field Notes exceeds the maximum encrypted value length of 10000 characters.' +
            "\n\n" +
            '[Folder] "Network": The field Name is too long.',
        ),
      );
    });

    it("shows the server's message for a key it can't match to an item, with the items it names", async () => {
      refuseWith({
        message: "The model state is invalid.",
        validationErrors: {
          "Ciphers[0].Name": ["The field Name is required."],
          "": ["Nothing was imported."],
          "Ciphers[7].Name": ["The field Name is required."],
        },
        object: "error",
      });

      await expect(importService.import(file(), "", null, null, false)).rejects.toThrow(
        new Error(
          '[1] [Login] "Mail": The field Name is required.' +
            "\n\nNothing was imported." +
            "\n\nThe field Name is required.",
        ),
      );
    });
  });
});

function createCipher(options: Partial<CipherView> = {}) {
  const cipher = new CipherView();

  cipher.name = options.name;
  cipher.type = options.type;
  cipher.folderId = options.folderId;
  cipher.collectionIds = options.collectionIds;
  cipher.organizationId = options.organizationId;

  return cipher;
}
